// Package loadtest puts a running Nacho under the load of docs/specification.md 4.1 and measures it: many
// members of one space with an open connection each, some of them writing into its default channel, some
// reading. What counts is how long a message takes from the moment it is sent until it is on every open
// connection, and how long reading calls of the API take. If asked, the owner also addresses everybody
// with @channel now and then; then it counts how long it takes until every other member hears of the
// notification.
//
// The members sign in without the pages of the sign-in: seed writes their accounts and sessions into the database,
// the sessions as api does after a sign-in with a password. Everything else goes through the ingress like a browser.
package loadtest

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Config says how much load and against what.
type Config struct {
	Origin *url.URL
	// API sends the calls of the API; WebSocket opens the connections (HTTP/1.1 only).
	API       *http.Client
	WebSocket *http.Client
	Pool      *pgxpool.Pool
	// Members of the space, each with one open connection.
	Members int
	// Senders write Rate messages a second together, for Duration.
	Senders  int
	Rate     float64
	Duration time.Duration
	// Readers send ReadRate reading calls a second together, during the same time.
	Readers  int
	ReadRate float64
	// MentionEvery is how often the owner sends a message to @channel during the same time; 0 never.
	MentionEvery time.Duration
	// Workflow switches a published workflow on in the channel that starts on a keyword (docs/specification.md
	// 3.25): WorkflowQuiet with a keyword no message of the load contains, so that sending only asks and compares;
	// WorkflowAnswer with one every message contains, so that each starts a run that replies in its thread. Empty
	// for none.
	Workflow string
	// Import is how many messages the import of a Slack workspace writes into another space during the same time
	// (docs/specification.md 3.34); 0 for none.
	Import int
	// Concurrency bounds how many members are signed in, join and connect at once.
	Concurrency int
	Logf        func(format string, args ...any)
}

// Targets are the values of 4.1 for one connection and one reading call.
var Targets = struct {
	Delivery, Read time.Duration
}{Delivery: 300 * time.Millisecond, Read: 200 * time.Millisecond}

// Report is what a run measured.
type Report struct {
	Members         int                `json:"members"`
	Connected       int                `json:"connected"`
	Connect         Summary            `json:"connect"`
	Sent            int                `json:"sent"`
	SendFailures    int                `json:"sendFailures"`
	Send            Summary            `json:"send"`
	Delivery        Summary            `json:"delivery"`
	Expected        int                `json:"expected"`
	Reads           map[string]Summary `json:"reads"`
	ReadFailures    int                `json:"readFailures"`
	ConnectionsLost int                `json:"connectionsLost"`
	// Mentions is how many messages addressed everybody; Notification measures how long each took until
	// it was on the connection of a member it notified, of NotificationsExpected.
	Mentions              int      `json:"mentions"`
	Notification          Summary  `json:"notification"`
	NotificationsExpected int      `json:"notificationsExpected"`
	Errors                []string `json:"errors,omitempty"`
}

// drain is how long receipts may still arrive after the last message is sent.
const drain = 10 * time.Second

// mentionReach is how many members besides those it names one message notifies at most (3.14).
const mentionReach = 10_000

// The workflows a run can switch on in the channel (Config.Workflow).
const (
	WorkflowQuiet  = "quiet"
	WorkflowAnswer = "answer"
)

func (c Config) validate() error {
	switch {
	case c.Workflow != "" && c.Workflow != WorkflowQuiet && c.Workflow != WorkflowAnswer:
		return fmt.Errorf("workflow is %q or %q, or empty for none", WorkflowQuiet, WorkflowAnswer)
	case c.Members < 2:
		return errors.New("at least two members")
	case c.Senders < 1 || c.Readers < 0 || c.Senders+c.Readers >= c.Members:
		return errors.New("senders and readers must be fewer than the members, the owner aside")
	case c.Rate <= 0 || c.Duration <= 0 || c.ReadRate < 0 || c.MentionEvery < 0:
		return errors.New("rate and duration must be positive")
	case c.MentionEvery > 0 && c.Members-1 > mentionReach:
		return fmt.Errorf("@channel notifies at most %d members; with more, nobody knows which", mentionReach)
	case c.Import < 0:
		return errors.New("an import has no negative number of messages")
	case c.Concurrency < 1:
		return errors.New("concurrency must be positive")
	}
	return nil
}

// Run seeds the members, builds the space, puts the load on it and cleans up again: the space is deleted,
// the sessions end.
func Run(ctx context.Context, cfg Config) (Report, error) {
	if err := cfg.validate(); err != nil {
		return Report{}, err
	}
	report := Report{Members: cfg.Members, Reads: map[string]Summary{}}
	client := &api{http: cfg.API, origin: cfg.Origin}

	cfg.Logf("Signing in %d people", cfg.Members)
	stamp := time.Now().Unix()
	people, err := seed(ctx, cfg.Pool, cfg.Members, cfg.Concurrency, cfg.Duration+time.Hour, stamp)
	defer func() {
		if err := unseed(context.WithoutCancel(ctx), cfg.Pool, people); err != nil {
			cfg.Logf("Sessions not ended: %v", err)
		}
	}()
	if err != nil {
		return report, err
	}

	owner := people[0]
	space, remove, err := createSpace(ctx, client, owner, fmt.Sprintf("last-%d", stamp), cfg.Logf)
	if err != nil {
		return report, err
	}
	defer remove()
	channel, err := defaultChannel(ctx, client, owner, space.Id)
	if err != nil {
		return report, err
	}

	cfg.Logf("%d people joining", cfg.Members-1)
	if err := join(ctx, client, owner, people[1:], space.Id, cfg.Concurrency); err != nil {
		return report, err
	}
	if cfg.Workflow != "" {
		cfg.Logf("Switching on a workflow that starts on a keyword (%s)", cfg.Workflow)
		if err := switchOnWorkflow(ctx, client, owner, space.Id, channel, cfg.Workflow); err != nil {
			return report, err
		}
	}

	stillImporting := func() error { return nil }
	if cfg.Import > 0 {
		cfg.Logf("Importing %d messages into another space", cfg.Import)
		// Deleting the space ends the import, if it has not ended by then.
		other, remove, err := createSpace(ctx, client, owner, fmt.Sprintf("last-%d-import", stamp), cfg.Logf)
		if err != nil {
			return report, err
		}
		defer remove()
		if stillImporting, err = startImport(ctx, client, owner, other.Id, cfg.Import); err != nil {
			return report, err
		}
	}

	cfg.Logf("Opening %d connections", cfg.Members)
	var connectTimes Sample
	conns := make([]*connection, len(people))
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(cfg.Concurrency)
	var firstErr errorOnce
	for i, p := range people {
		group.Go(func() error {
			start := time.Now()
			conn, err := connect(groupCtx, cfg.WebSocket, cfg.Origin, p, space.Id, channel)
			if err != nil {
				firstErr.set(fmt.Errorf("connect %s: %w", p.name, err))
				return nil
			}
			connectTimes.Add(time.Since(start))
			conns[i] = conn
			return nil
		})
	}
	_ = group.Wait()
	defer func() {
		for _, conn := range conns {
			if conn != nil {
				conn.close()
			}
		}
	}()
	report.Connect = connectTimes.Summary()
	report.Connected = report.Connect.Count
	if err := firstErr.get(); err != nil {
		report.Errors = append(report.Errors, err.Error())
	}

	// Every connection counts what reaches it; sent holds the moment each message left, mentioned the
	// one of each message to @channel, by its ID, once the server named it.
	var sent, mentioned sync.Map
	var delivery Sample
	var notified arrivals
	var lost atomic.Int64
	receiveCtx, stopReceiving := context.WithCancel(ctx)
	var receivers sync.WaitGroup
	for _, conn := range conns {
		if conn == nil {
			continue
		}
		receivers.Go(func() {
			_ = conn.receive(receiveCtx, func(clientID uuid.UUID, at time.Time) {
				if start, ok := sent.Load(clientID); ok {
					delivery.Add(at.Sub(start.(time.Time)))
				}
			}, notified.add)
			// Reading ends when the run stops it; before that, only because the connection broke.
			if receiveCtx.Err() == nil {
				lost.Add(1)
			}
		})
	}

	cfg.Logf("For %s, %.1f messages and %.1f reads per second", cfg.Duration, cfg.Rate, cfg.ReadRate)
	senders := people[1 : 1+cfg.Senders]
	readers := people[1+cfg.Senders : 1+cfg.Senders+cfg.Readers]
	var sendTimes Sample
	var sendFailures, readFailures atomic.Int64
	reads := map[string]*Sample{}
	for _, read := range readCalls {
		reads[read.name] = &Sample{}
	}
	var inflight sync.WaitGroup
	var mentions atomic.Int64
	// post sends one message as p, its text prefix and an ID, and returns what the server made of it.
	post := func(p *person, prefix string) (openapi.Message, time.Time, bool) {
		clientID := uuid.New()
		start := time.Now()
		sent.Store(clientID, start)
		var message openapi.Message
		elapsed, err := client.call(ctx, p, http.MethodPost,
			path.Join("/api/v1/spaces", space.Id.String(), "conversations", channel.String(), "messages"),
			openapi.ConversationMessageCreate{ClientId: clientID, Body: prefix + clientID.String()}, &message)
		if err != nil {
			sent.Delete(clientID)
			sendFailures.Add(1)
			firstErr.set(fmt.Errorf("send: %w", err))
			return message, start, false
		}
		sendTimes.Add(elapsed)
		return message, start, true
	}
	tickers := []ticker{{rate: cfg.Rate, each: func(n int) {
		inflight.Go(func() { post(senders[n%len(senders)], "Last ") })
	}}}
	if cfg.MentionEvery > 0 {
		tickers = append(tickers, ticker{rate: float64(time.Second) / float64(cfg.MentionEvery), each: func(int) {
			inflight.Go(func() {
				if message, start, ok := post(owner, "<@channel> Last "); ok {
					mentioned.Store(message.Id, start)
					mentions.Add(1)
				}
			})
		}})
	}
	if len(readers) > 0 && cfg.ReadRate > 0 {
		tickers = append(tickers, ticker{rate: cfg.ReadRate, each: func(n int) {
			reader, which := readTurn(n, len(readers), len(readCalls))
			p := readers[reader]
			call := readCalls[which]
			inflight.Go(func() {
				elapsed, err := client.call(ctx, p, http.MethodGet, call.path(space.Id, channel), nil, nil)
				if err != nil {
					readFailures.Add(1)
					firstErr.set(fmt.Errorf("read %s: %w", call.name, err))
					return
				}
				reads[call.name].Add(elapsed)
			})
		}})
	}
	loadCtx, stopLoad := context.WithTimeout(ctx, cfg.Duration)
	tick(loadCtx, tickers...)
	stopLoad()
	if err := stillImporting(); err != nil {
		firstErr.set(err)
	}
	inflight.Wait()
	cfg.Logf("Waiting for the last deliveries")
	// The owner hears of no message of its own.
	others := report.Connected
	if conns[0] != nil {
		others--
	}
	report.Mentions = int(mentions.Load())
	report.NotificationsExpected = report.Mentions * others
	waitForReceipts(ctx, func() bool {
		return delivery.Count() >= countSent(&sent)*report.Connected && notified.count() >= report.NotificationsExpected
	})
	stopReceiving()
	receivers.Wait()

	report.Send = sendTimes.Summary()
	report.Sent = report.Send.Count
	report.SendFailures = int(sendFailures.Load())
	report.Delivery = delivery.Summary()
	report.Expected = report.Sent * report.Connected
	report.ReadFailures = int(readFailures.Load())
	report.ConnectionsLost = int(lost.Load())
	report.Notification = notified.since(&mentioned).Summary()
	for name, sample := range reads {
		report.Reads[name] = sample.Summary()
	}
	if err := firstErr.get(); err != nil && len(report.Errors) == 0 {
		report.Errors = append(report.Errors, err.Error())
	}
	return report, nil
}

// readCalls are the reading calls of the web client that a member sends most: the history of the
// conversation in front, the list of conversations, a page of members and a search. The search takes its turns in either
// order, for a word and for the beginning of one (docs/specification.md 3.12): more searches would run into its limit.
// Every message of the load has the word, so each of them asks for the search with the most hits there is.
var readCalls = []struct {
	name string
	path func(space, conversation uuid.UUID) string
}{
	{"messages", historyPath},
	{"conversations", conversationsPath},
	{"members", membersPath},
	{"search", searchPath("Last")},
	{"messages", historyPath},
	{"conversations", conversationsPath},
	{"members", membersPath},
	{"ranked search", searchPath("Last&sort=relevance")},
	{"messages", historyPath},
	{"conversations", conversationsPath},
	{"members", membersPath},
	{"beginning", searchPath("Las")},
	{"messages", historyPath},
	{"conversations", conversationsPath},
	{"members", membersPath},
	{"ranked beginning", searchPath("Las&sort=relevance")},
}

func searchPath(query string) func(space, conversation uuid.UUID) string {
	return func(space, _ uuid.UUID) string {
		return "/api/v1/spaces/" + space.String() + "/messages?query=" + query
	}
}

func historyPath(space, conversation uuid.UUID) string {
	return "/api/v1/spaces/" + space.String() + "/conversations/" + conversation.String() + "/messages?limit=50"
}

func conversationsPath(space, _ uuid.UUID) string {
	return "/api/v1/spaces/" + space.String() + "/conversations"
}

func membersPath(space, _ uuid.UUID) string {
	return "/api/v1/spaces/" + space.String() + "/members?limit=100"
}

// createSpace creates a space of owner and returns how to delete it again.
func createSpace(ctx context.Context, client *api, owner *person, slug string, logf func(string, ...any)) (openapi.Space, func(), error) {
	var space openapi.Space
	if _, err := client.call(ctx, owner, http.MethodPost, "/api/v1/spaces", openapi.SpaceCreate{Name: slug, Slug: slug}, &space); err != nil {
		return space, nil, fmt.Errorf("create space: %w", err)
	}
	return space, func() {
		_, err := client.call(context.WithoutCancel(ctx), owner, http.MethodPut, "/api/v1/spaces/"+space.Id.String()+"/deletion",
			openapi.SpaceDeletionRequest{Slug: space.Slug}, nil)
		if err != nil {
			logf("Space %s not deleted: %v", space.Slug, err)
		}
	}, nil
}

func defaultChannel(ctx context.Context, client *api, owner *person, spaceID uuid.UUID) (uuid.UUID, error) {
	var list openapi.ConversationList
	if _, err := client.call(ctx, owner, http.MethodGet, "/api/v1/spaces/"+spaceID.String()+"/conversations", nil, &list); err != nil {
		return uuid.Nil, fmt.Errorf("conversations: %w", err)
	}
	for _, c := range list.Items {
		if c.IsDefault {
			return c.Id, nil
		}
	}
	return uuid.Nil, errors.New("the new space has no default channel")
}

// switchOnWorkflow creates a workflow that starts on a keyword, switches it on in the channel and publishes it. Every
// message of the load begins with "Last ": the answer workflow starts on that, the quiet one on a word none contains.
func switchOnWorkflow(ctx context.Context, client *api, owner *person, spaceID, channel uuid.UUID, kind string) error {
	keyword := "never-in-a-load-message"
	if kind == WorkflowAnswer {
		keyword = "last"
	}
	var trigger openapi.WorkflowTrigger
	if err := trigger.FromWorkflowTriggerMessagePosted(openapi.WorkflowTriggerMessagePosted{
		Kind: openapi.MessagePosted, Keywords: []string{keyword},
	}); err != nil {
		return err
	}
	var step openapi.WorkflowStep
	text := "Seen, {{trigger.member}}."
	if err := step.FromWorkflowStepSendMessage(openapi.WorkflowStepSendMessage{
		Id: uuid.New(), Type: openapi.SendMessage, Text: &text, To: &openapi.WorkflowDestination{Kind: openapi.WorkflowDestinationKindThread},
	}); err != nil {
		return err
	}
	base := "/api/v1/spaces/" + spaceID.String() + "/workflows"
	name := "Load"
	var created openapi.Workflow
	_, err := client.call(ctx, owner, http.MethodPost, base, openapi.WorkflowCreate{
		Name: &name, Bot: &openapi.BotCreate{Name: "Load"}, Trigger: &trigger, Steps: &[]openapi.WorkflowStep{step},
	}, &created)
	if err != nil {
		return fmt.Errorf("create workflow: %w", err)
	}
	if _, err := client.call(ctx, owner, http.MethodPut, base+"/"+created.Id.String()+"/channels/"+channel.String(), nil, nil); err != nil {
		return fmt.Errorf("switch workflow on: %w", err)
	}
	if _, err := client.call(ctx, owner, http.MethodPut, base+"/"+created.Id.String()+"/publication", nil, nil); err != nil {
		return fmt.Errorf("publish workflow: %w", err)
	}
	return nil
}

// join brings everybody but the owner into the space over a link, as people with an invitation would.
func join(ctx context.Context, client *api, owner *person, people []*person, spaceID uuid.UUID, concurrency int) error {
	var invitation openapi.Invitation
	if _, err := client.call(ctx, owner, http.MethodPost, "/api/v1/spaces/"+spaceID.String()+"/invitations",
		openapi.InvitationCreate{Kind: openapi.Link}, &invitation); err != nil {
		return fmt.Errorf("invitation: %w", err)
	}
	if invitation.Url == nil {
		return errors.New("the invitation has no link")
	}
	link, err := url.Parse(*invitation.Url)
	if err != nil {
		return err
	}
	token := path.Base(link.Path)
	group, ctx := errgroup.WithContext(ctx)
	group.SetLimit(concurrency)
	for _, p := range people {
		group.Go(func() error {
			if _, err := client.call(ctx, p, http.MethodPut, "/api/v1/invitations/"+url.PathEscape(token)+"/acceptance", nil, nil); err != nil {
				return fmt.Errorf("%s joins: %w", p.name, err)
			}
			return nil
		})
	}
	return group.Wait()
}

// ticker calls each n times a second, counting from 0, until ctx ends.
type ticker struct {
	rate float64
	each func(n int)
}

// tick runs the tickers alongside until ctx ends.
func tick(ctx context.Context, tickers ...ticker) {
	var wg sync.WaitGroup
	run := func(t ticker) {
		interval := time.Duration(float64(time.Second) / t.rate)
		clock := time.NewTicker(interval)
		defer clock.Stop()
		for n := 0; ; n++ {
			t.each(n)
			select {
			case <-ctx.Done():
				return
			case <-clock.C:
			}
		}
	}
	for _, t := range tickers {
		wg.Go(func() { run(t) })
	}
	wg.Wait()
}

func countSent(sent *sync.Map) int {
	n := 0
	sent.Range(func(any, any) bool { n++; return true })
	return n
}

// waitForReceipts waits until done says that every expected receipt is there, or drain has passed.
func waitForReceipts(ctx context.Context, done func() bool) {
	deadline := time.Now().Add(drain)
	for time.Now().Before(deadline) && ctx.Err() == nil {
		if done() {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// arrivals notes when a notification reached a connection, by its message. The event may come before the
// sender knows the ID of the message, so the time it took is counted afterwards.
type arrivals struct {
	mu   sync.Mutex
	seen []arrival
}

type arrival struct {
	messageID uuid.UUID
	at        time.Time
}

func (a *arrivals) add(messageID uuid.UUID, at time.Time) {
	a.mu.Lock()
	a.seen = append(a.seen, arrival{messageID: messageID, at: at})
	a.mu.Unlock()
}

func (a *arrivals) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.seen)
}

// since measures each arrival from the moment its message left, as sent holds it; others do not count.
func (a *arrivals) since(sent *sync.Map) *Sample {
	a.mu.Lock()
	defer a.mu.Unlock()
	var sample Sample
	for _, seen := range a.seen {
		if start, ok := sent.Load(seen.messageID); ok {
			sample.Add(seen.at.Sub(start.(time.Time)))
		}
	}
	return &sample
}

// errorOnce keeps the first error of many goroutines.
type errorOnce struct {
	mu  sync.Mutex
	err error
}

func (e *errorOnce) set(err error) {
	e.mu.Lock()
	if e.err == nil {
		e.err = err
	}
	e.mu.Unlock()
}

func (e *errorOnce) get() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.err
}

// readTurn names the reader and the call of the n-th read. Every reader goes through all calls in turn: if
// the call followed n alone, a number of readers that shares a divisor with the number of calls would keep
// each reader on one call, and the readers that only search would run into the limit of the search.
func readTurn(n, readers, calls int) (reader, call int) {
	return n % readers, (n / readers) % calls
}
