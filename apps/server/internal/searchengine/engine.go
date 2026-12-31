// Package searchengine is the search in messages with OpenSearch, the optional engine beside that of PostgreSQL
// (docs/specification.md 5.11): what its index looks like, what is written to it and how it is asked. It knows neither
// the database nor who may read what. internal/chat brings the messages here, says which conversations a search may
// look at, and reads and checks what it finds in PostgreSQL. Whatever goes wrong here costs a search the parts of words
// and nothing else.
package searchengine

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/opensearch"
)

const (
	// LookInterval is how often a pod asks whether the engine answers and its index is up to date.
	LookInterval = 5 * time.Second
	// lookTimeout is how long it waits for that. It is longer than a search waits: an engine that is only slow is not
	// down.
	lookTimeout = 4 * time.Second
	// pause is how long a pod asks PostgreSQL alone after a search with the engine failed, so that not every reader waits
	// for one that does not answer.
	pause = 15 * time.Second
	// largestDelay is how far the index may be behind for searches to go to it: what was sent before that is found.
	largestDelay = 30 * time.Second
	// hold is how long nobody writes after it failed: an engine whose disk is full answers and refuses every message.
	hold = 10 * time.Second
	// awaitInterval is how often somebody who waits for the engine looks whether it is there.
	awaitInterval = 250 * time.Millisecond
	// batchTimeout is how long the documents that go together may take, in one request or several (opensearch.Client.Bulk).
	batchTimeout = 100 * time.Second
	// batches is how many of these a pod has under way at once. What comes meanwhile goes together with the next.
	batches = 2
	// removed is the version of a document that is gone for good: no revision reaches it.
	removed = math.MaxInt64 - 1
	// metaLooks is where the index notes how often somebody has looked at it (Engine.Note).
	metaLooks = "looks"
)

// ErrNoIndex says that the index to write to is not there. It is built anew from PostgreSQL, with everything that could
// not be written.
var ErrNoIndex = errors.New("the index of the search engine does not exist")

// Engine is the engine of an installation. It says whether it answers as a metric (prometheus.Collector).
type Engine struct {
	client *opensearch.Client
	prefix string
	names  *regexp.Regexp
	now    func() time.Time

	up       prometheus.Gauge
	searches *prometheus.CounterVec

	mu sync.Mutex
	// answers is whether the engine answered the last time somebody asked, and heldUntil when it is written to again
	// after that failed.
	answers   bool
	heldUntil time.Time
	// ready is whether searches may go to the index, and pausedUntil when they may again after one failed.
	ready       bool
	pausedUntil time.Time
	// next holds, for each index, what goes with the next request.
	next   map[string]*batch
	flight chan struct{}
}

// New returns the engine that client talks to. Its indices begin with prefix: several installations can share one
// OpenSearch, each with a prefix of its own.
func New(client *opensearch.Client, prefix string) *Engine {
	e := &Engine{
		client: client, prefix: prefix, now: time.Now,
		names: regexp.MustCompile(`^` + regexp.QuoteMeta(prefix) + `-messages-v\d+-\d{14}-[0-9a-f]{8}$`),
		up: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "nacho_search_engine_up",
			Help: "Whether the search engine (OpenSearch) answers this pod: 1, or 0. Only where the installation has one.",
		}),
		searches: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "nacho_searches_total",
			Help: "Searches in messages by what answered them: opensearch, or postgresql while the search engine could not. Only where the installation has one.",
		}, []string{"engine"}),
		next: map[string]*batch{}, flight: make(chan struct{}, batches),
	}
	// Every series from the start: a rate over a counter that appears late misses its first increase.
	for _, engine := range []string{AnsweredHere, AnsweredByDatabase} {
		e.searches.WithLabelValues(engine)
	}
	return e
}

func (e *Engine) Describe(ch chan<- *prometheus.Desc) { e.up.Describe(ch) }

func (e *Engine) Collect(ch chan<- prometheus.Metric) { e.up.Collect(ch) }

// Searches is the metric of Answered, for the pods that search.
func (e *Engine) Searches() prometheus.Collector { return e.searches }

// What answered a search, the label of the metric.
const (
	AnsweredHere       = "opensearch"
	AnsweredByDatabase = "postgresql"
)

// Answered counts a search by what answered it.
func (e *Engine) Answered(engine string) { e.searches.WithLabelValues(engine).Inc() }

// alias is the name searches go to: it stands for the index that is complete.
func (e *Engine) alias() string { return e.prefix + "-messages" }

// writeAlias is the name of an index for whoever writes to it (opensearch.Client.Bulk).
func writeAlias(index string) string { return index + "-write" }

// State is what PostgreSQL knows of the index.
type State struct {
	// Index is its name, empty where nobody keeps one.
	Index    string
	Layout   int32
	Complete bool
	// Delay is for how long the change that has waited longest has not been written.
	Delay time.Duration
}

// Look finds out whether the engine answers, and whether its index can be asked: the one state names, if it is complete
// and up to date.
func (e *Engine) Look(ctx context.Context, state State) {
	ctx, cancel := context.WithTimeout(ctx, lookTimeout)
	defer cancel()
	index, err := e.published(ctx)
	ready := err == nil && index != "" && index == state.Index && state.Layout == Layout && state.Complete && state.Delay < largestDelay
	if ready {
		ready, err = e.whole(ctx, index)
	}
	if ctx.Err() != nil && errors.Is(context.Cause(ctx), context.Canceled) {
		return // the pod stops
	}
	e.mu.Lock()
	before := e.ready
	e.setAnswers(ctx, err)
	e.ready = ready
	e.mu.Unlock()
	if ready != before {
		slog.InfoContext(ctx, "search engine", "searches", ready, "index", state.Index, "complete", state.Complete, "delay", state.Delay.Round(time.Second).String())
	}
}

// published returns the index that searches reach, empty without one.
func (e *Engine) published(ctx context.Context) (string, error) {
	var aliases map[string]ignored
	// Among its own indices: OpenSearch refuses a question about all of them to a user who may only see these.
	err := e.client.Do(ctx, http.MethodGet, e.alias()+"-v*/_alias/"+e.alias(), nil, nil, &aliases)
	if opensearch.Missing(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if len(aliases) != 1 {
		return "", nil
	}
	for index := range aliases {
		return index, nil
	}
	return "", nil
}

// whole reports whether an index can be searched, by asking it something: OpenSearch refuses that while a part of the
// index is missing, although it answers itself. The error says that it does not, or that it does not let Nacho search:
// another index would change nothing about that.
func (e *Engine) whole(ctx context.Context, index string) (bool, error) {
	nothing := object{"size": 0, "query": object{"match_none": object{}}}
	err := e.client.Do(ctx, http.MethodPost, index+"/_search", url.Values{"allow_partial_search_results": {"false"}}, nothing, nil)
	var refusal *opensearch.Error
	if errors.As(err, &refusal) && refusal.Status != http.StatusUnauthorized && refusal.Status != http.StatusForbidden {
		return false, nil
	}
	return err == nil, err
}

// ignored is a part of an answer nobody reads.
type ignored = struct{}

// setAnswers notes whether the engine answers, and says so in the log when that changes. The caller holds mu.
func (e *Engine) setAnswers(ctx context.Context, err error) {
	answers := err == nil
	if answers {
		e.up.Set(1)
	} else {
		e.up.Set(0)
	}
	if answers == e.answers {
		return
	}
	e.answers = answers
	if answers {
		slog.InfoContext(ctx, "search engine answers")
	} else {
		slog.WarnContext(ctx, "search engine does not answer", "error", err)
	}
}

// Ready reports whether searches may go to the engine now.
func (e *Engine) Ready() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.ready && !e.now().Before(e.pausedUntil)
}

// Pause keeps searches away from the engine for a while, after one of them failed with err.
func (e *Engine) Pause(ctx context.Context, err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.now().Before(e.pausedUntil) {
		return
	}
	e.pausedUntil = e.now().Add(pause)
	slog.WarnContext(ctx, "search with the search engine failed, PostgreSQL answers for now", "error", err, "for", pause.String())
}

// Await waits until the engine can be written to, at most for wait, and reports whether it can.
func (e *Engine) Await(ctx context.Context, wait time.Duration) bool {
	end := time.NewTimer(wait)
	defer end.Stop()
	look := time.NewTicker(awaitInterval)
	defer look.Stop()
	for {
		e.mu.Lock()
		writable := e.answers && !e.now().Before(e.heldUntil)
		e.mu.Unlock()
		if writable {
			return true
		}
		select {
		case <-look.C:
		case <-end.C:
			return false
		case <-ctx.Done():
			return false
		}
	}
}

// failed notes that writing failed and returns the error for it. For a while nobody writes then.
func (e *Engine) failed(ctx context.Context, err error) error {
	err = fmt.Errorf("write to the search engine: %w", err)
	if ctx.Err() != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.now().Before(e.heldUntil) {
		slog.WarnContext(ctx, "nothing is written to the search engine for now", "error", err, "for", hold.String())
	}
	e.heldUntil = e.now().Add(hold)
	return err
}

// Write brings documents into an index and takes others out of it, those of the messages gone in space. What the index
// has in a newer revision stays as it is. It returns ErrNoIndex without the index; any other error means that some of
// it may not be written.
func (e *Engine) Write(ctx context.Context, index string, documents []Document, space uuid.UUID, gone []uuid.UUID) error {
	actions := make([]opensearch.Action, 0, len(documents)+len(gone))
	for _, document := range documents {
		actions = append(actions, opensearch.Action{
			ID: document.ID.String(), Routing: document.Space.String(), Version: int64(document.Revision), Document: document.fields(),
		})
	}
	for _, id := range gone {
		actions = append(actions, opensearch.Action{ID: id.String(), Routing: space.String(), Version: removed})
	}
	if len(actions) == 0 {
		return nil
	}
	results, err := e.send(ctx, index, actions)
	if opensearch.Missing(err) {
		return ErrNoIndex
	}
	if err != nil {
		return e.failed(ctx, err)
	}
	for i, result := range results {
		switch {
		case result.Status >= 200 && result.Status <= 299:
		case result.Status == http.StatusConflict:
			// The index has a newer one.
		case result.Kind == "index_not_found_exception":
			return ErrNoIndex
		case result.Status == http.StatusNotFound:
			// There was nothing to take out.
		case result.Status != http.StatusBadRequest:
			// Too much at once, a disk that is full, a right that is missing: it works once that is over.
			return e.failed(ctx, &opensearch.Error{Status: result.Status, Kind: result.Kind})
		default:
			// It would be refused the next time as well, and hold up nothing but itself: the message is not found with the
			// engine.
			slog.ErrorContext(ctx, "search engine refuses a message", "messageId", actions[i].ID, "status", result.Status, "kind", result.Kind)
		}
	}
	return nil
}

// batch is what goes to an index together.
type batch struct {
	actions []opensearch.Action
	results []opensearch.Result
	err     error
	done    chan struct{}
}

// send adds actions to the next batch for the index and waits for it. While others are under way it fills up, so that
// many messages at once make few requests.
func (e *Engine) send(ctx context.Context, index string, actions []opensearch.Action) ([]opensearch.Result, error) {
	e.mu.Lock()
	together := e.next[index]
	if together == nil {
		together = &batch{done: make(chan struct{})}
		e.next[index] = together
		go e.carryOut(index, together)
	}
	from := len(together.actions)
	together.actions = append(together.actions, actions...)
	e.mu.Unlock()
	select {
	case <-together.done:
		if together.err != nil {
			return nil, together.err
		}
		return together.results[from : from+len(actions)], nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// carryOut writes a batch once it is its turn. It belongs to several jobs, so none of them ends it.
func (e *Engine) carryOut(index string, together *batch) {
	e.flight <- struct{}{}
	defer func() { <-e.flight }()
	e.mu.Lock()
	delete(e.next, index)
	e.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), batchTimeout)
	defer cancel()
	together.results, together.err = e.client.Bulk(ctx, writeAlias(index), together.actions)
	close(together.done)
}

// Create makes a new, empty index and returns its name.
func (e *Engine) Create(ctx context.Context) (string, error) {
	random := make([]byte, 4)
	_, _ = rand.Read(random)
	index := e.alias() + "-v" + strconv.Itoa(Layout) + "-" + e.now().UTC().Format("20060102150405") + "-" + hex.EncodeToString(random)
	if err := e.client.Do(ctx, http.MethodPut, index, nil, definition(index), nil); err != nil {
		return "", fmt.Errorf("create index: %w", err)
	}
	return index, nil
}

// Names reports whether an index has a name that this installation gives. Under another prefix it has other ones.
func (e *Engine) Names(index string) bool { return e.names.MatchString(index) }

// Condition is how an index is found.
type Condition struct {
	// Looks is the number it notes (Note).
	Looks int64
	// Writable and Published are whether Write reaches it and whether searches do.
	Writable  bool
	Published bool
	// Whole is whether all of it is there.
	Whole bool
}

// Inspect returns the condition of an index, the zero value without it.
func (e *Engine) Inspect(ctx context.Context, index string) (Condition, error) {
	var answer map[string]struct {
		Aliases  map[string]ignored `json:"aliases"`
		Mappings struct {
			Meta map[string]int64 `json:"_meta"`
		} `json:"mappings"`
	}
	err := e.client.Do(ctx, http.MethodGet, index, nil, nil, &answer)
	if opensearch.Missing(err) {
		return Condition{}, nil
	}
	if err != nil {
		return Condition{}, fmt.Errorf("read index: %w", err)
	}
	found := answer[index]
	condition := Condition{Looks: found.Mappings.Meta[metaLooks]}
	_, condition.Writable = found.Aliases[writeAlias(index)]
	_, condition.Published = found.Aliases[e.alias()]
	if condition.Whole, err = e.whole(ctx, index); err != nil {
		return Condition{}, fmt.Errorf("search index: %w", err)
	}
	return condition, nil
}

// Note writes a number into the index, beside its documents.
func (e *Engine) Note(ctx context.Context, index string, looks int64) error {
	if err := e.client.Do(ctx, http.MethodPut, index+"/_mapping", nil, object{"_meta": object{metaLooks: looks}}, nil); err != nil {
		return fmt.Errorf("note look at index: %w", err)
	}
	return nil
}

// Publish lets searches see an index that is complete, and nothing of any other.
func (e *Engine) Publish(ctx context.Context, index string) error {
	settings := object{"index": object{"refresh_interval": refreshInterval}}
	if err := e.client.Do(ctx, http.MethodPut, index+"/_settings", nil, settings, nil); err != nil {
		return fmt.Errorf("set up index for searches: %w", err)
	}
	if err := e.refresh(ctx, index); err != nil {
		return err
	}
	published, err := e.indices(ctx)
	if err != nil {
		return err
	}
	actions := []object{{"add": object{"index": index, "alias": e.alias()}}}
	for other, aliases := range published {
		if _, seen := aliases[e.alias()]; seen && other != index {
			actions = append(actions, object{"remove": object{"index": other, "alias": e.alias()}})
		}
	}
	// All of them at once: no search meets two indices, or none.
	if err := e.client.Do(ctx, http.MethodPost, "_aliases", nil, object{"actions": actions}, nil); err != nil {
		return fmt.Errorf("publish index: %w", err)
	}
	return nil
}

// Refresh shows searches what was written so far, which they see within a second otherwise.
func (e *Engine) Refresh(ctx context.Context) error { return e.refresh(ctx, e.alias()) }

func (e *Engine) refresh(ctx context.Context, index string) error {
	if err := e.client.Do(ctx, http.MethodPost, index+"/_refresh", nil, nil, nil); err != nil {
		return fmt.Errorf("refresh index: %w", err)
	}
	return nil
}

// indices returns the indices of this installation, each with its aliases.
func (e *Engine) indices(ctx context.Context) (map[string]map[string]ignored, error) {
	var answer map[string]struct {
		Aliases map[string]ignored `json:"aliases"`
	}
	if err := e.client.Do(ctx, http.MethodGet, e.alias()+"-v*/_alias", nil, nil, &answer); err != nil && !opensearch.Missing(err) {
		return nil, fmt.Errorf("list indices: %w", err)
	}
	found := map[string]map[string]ignored{}
	for index, of := range answer {
		// Another installation can have a prefix that begins like this one.
		if e.Names(index) {
			found[index] = of.Aliases
		}
	}
	return found, nil
}

// RemoveOthers removes every index of this installation but one, or all of them.
func (e *Engine) RemoveOthers(ctx context.Context, index string) error {
	found, err := e.indices(ctx)
	if err != nil {
		return err
	}
	for other := range found {
		if other == index {
			continue
		}
		if err := e.client.Do(ctx, http.MethodDelete, other, nil, nil, nil); err != nil && !opensearch.Missing(err) {
			return fmt.Errorf("remove index: %w", err)
		}
		slog.InfoContext(ctx, "index of the search engine removed", "index", other)
	}
	return nil
}

// Expunge has the parts of the index written anew that still hold a removed document, or an earlier revision of one:
// until then its text lies on the disk, although no search finds it. OpenSearch goes on with it by itself. What was
// removed in the last half minute it still keeps for its copies: that goes the next time.
func (e *Engine) Expunge(ctx context.Context, index string) error {
	var stats struct {
		All struct {
			Total struct {
				Docs struct {
					Deleted int64 `json:"deleted"`
				} `json:"docs"`
			} `json:"total"`
		} `json:"_all"`
	}
	if err := e.client.Do(ctx, http.MethodGet, index+"/_stats/docs", nil, nil, &stats); err != nil {
		return fmt.Errorf("count removed documents: %w", err)
	}
	if stats.All.Total.Docs.Deleted == 0 {
		return nil
	}
	query := url.Values{"only_expunge_deletes": {"true"}, "wait_for_completion": {"false"}}
	if err := e.client.Do(ctx, http.MethodPost, index+"/_forcemerge", query, nil, nil); err != nil {
		return fmt.Errorf("expunge removed documents: %w", err)
	}
	return nil
}
