package searchengine

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/opensearch"
)

// openSearch answers as a test wants it to.
type openSearch struct {
	*Engine
	mu       sync.Mutex
	at       time.Time
	answer   http.HandlerFunc
	requests []string
}

func newOpenSearch(t *testing.T, answer http.HandlerFunc) *openSearch {
	t.Helper()
	o := &openSearch{at: time.Now(), answer: answer}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o.mu.Lock()
		o.requests = append(o.requests, r.Method+" "+r.URL.Path)
		answer := o.answer
		o.mu.Unlock()
		answer(w, r)
	}))
	t.Cleanup(server.Close)
	address, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	o.Engine = New(opensearch.New(opensearch.Config{URL: address}), "nacho")
	o.now = func() time.Time {
		o.mu.Lock()
		defer o.mu.Unlock()
		return o.at
	}
	return o
}

func (o *openSearch) passes(d time.Duration) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.at = o.at.Add(d)
}

func (o *openSearch) answers(answer http.HandlerFunc) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.answer = answer
}

func (o *openSearch) asked() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	asked := o.requests
	o.requests = nil
	return asked
}

func says(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

const current = "nacho-messages-v1-20261231120000-0123abcd"

// published is where the engine is asked for the index: among those of the installation only, as its user may see no
// others.
const published = "/nacho-messages-v*/_alias/nacho-messages"

// publishes is an engine whose searches go to this index.
func publishes(index string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == published {
			_, _ = io.WriteString(w, `{"`+index+`":{"aliases":{"nacho-messages":{}}}}`)
			return
		}
		_, _ = io.WriteString(w, `{"hits":{"hits":[]}}`)
	}
}

// publishesAndSays is an engine that has the index and answers a search in it with this.
func publishesAndSays(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == published {
			publishes(current)(w, r)
			return
		}
		says(status, body)(w, r)
	}
}

func TestSearchesGoToAnEngineWhoseIndexIsUpToDate(t *testing.T) {
	t.Parallel()
	good := State{Index: current, Layout: Layout, Complete: true, Delay: largestDelay - time.Second}
	for name, tc := range map[string]struct {
		change func(*State)
		answer http.HandlerFunc
		want   bool
		up     float64
	}{
		"up to date":                {func(*State) {}, publishes(current), true, 1},
		"behind":                    {func(s *State) { s.Delay = largestDelay }, publishes(current), false, 1},
		"being built":               {func(s *State) { s.Complete = false }, publishes(current), false, 1},
		"another layout":            {func(s *State) { s.Layout++ }, publishes(current), false, 1},
		"another index published":   {func(*State) {}, publishes("nacho-messages-v1-20261231120000-ffffffff"), false, 1},
		"none known":                {func(s *State) { s.Index = "" }, publishes(current), false, 1},
		"none published":            {func(*State) {}, says(404, `{"error":"alias [nacho-messages] missing","status":404}`), false, 1},
		"it refuses":                {func(*State) {}, says(503, `{"error":{"type":"cluster_block_exception"},"status":503}`), false, 0},
		"it wants another password": {func(*State) {}, says(401, "Unauthorized"), false, 0},
		"its shards are not there":  {func(*State) {}, publishesAndSays(503, `{"error":{"type":"search_phase_execution_exception"},"status":503}`), false, 1},
		"Nacho may not search it":   {func(*State) {}, publishesAndSays(403, `{"error":{"type":"security_exception"},"status":403}`), false, 0},
	} {
		o := newOpenSearch(t, tc.answer)
		if o.Ready() {
			t.Errorf("%s: ready before the first look", name)
		}
		state := good
		tc.change(&state)
		o.Look(t.Context(), state)
		if got := o.Ready(); got != tc.want {
			t.Errorf("%s: ready %t, want %t", name, got, tc.want)
		}
		if got := testutil.ToFloat64(o.up); got != tc.up {
			t.Errorf("%s: nacho_search_engine_up is %v, want %v", name, got, tc.up)
		}
	}
}

// After a search that failed nobody asks the engine for a while, however it answers a look, and then again.
func TestAFailedSearchKeepsTheNextOnesAway(t *testing.T) {
	t.Parallel()
	o := newOpenSearch(t, publishes(current))
	state := State{Index: current, Layout: Layout, Complete: true}
	o.Look(t.Context(), state)
	o.Pause(t.Context(), errors.New("too slow"))
	o.passes(pause - time.Second)
	o.Look(t.Context(), state)
	// Another search that was under way fails as well: the pause does not begin again.
	o.Pause(t.Context(), errors.New("too slow"))
	if o.Ready() {
		t.Error("asked again before the pause is over")
	}
	o.passes(time.Second)
	if !o.Ready() {
		t.Error("not asked again after the pause")
	}
}

// Writing that failed holds up every other job for a while instead of having each of them fail; what the engine refuses
// for good is passed over.
func TestWritingThatFailedWaits(t *testing.T) {
	t.Parallel()
	o := newOpenSearch(t, publishes(current))
	if o.Await(t.Context(), 0) {
		t.Error("written to before the first look")
	}
	o.Look(t.Context(), State{})
	if !o.Await(t.Context(), 0) {
		t.Fatal("not written to although it answers")
	}
	document := Document{ID: uuid.New(), Revision: 1}
	write := func() error { return o.Write(t.Context(), current, []Document{document}, uuid.New(), nil) }
	for name, tc := range map[string]struct {
		answer  http.HandlerFunc
		noIndex bool
		fails   bool
	}{
		"written":            {says(200, `{"items":[{"index":{"status":201}}]}`), false, false},
		"a newer one there":  {says(200, `{"items":[{"index":{"status":409,"error":{"type":"version_conflict_engine_exception"}}}]}`), false, false},
		"refused for good":   {says(200, `{"items":[{"index":{"status":400,"error":{"type":"mapper_parsing_exception"}}}]}`), false, false},
		"nothing to remove":  {says(200, `{"items":[{"delete":{"status":404}}]}`), false, false},
		"no index":           {says(200, `{"items":[{"index":{"status":404,"error":{"type":"index_not_found_exception"}}}]}`), true, false},
		"no index at all":    {says(404, `{"error":{"type":"index_not_found_exception"},"status":404}`), true, false},
		"too much at once":   {says(200, `{"items":[{"index":{"status":429,"error":{"type":"rejected_execution_exception"}}}]}`), false, true},
		"its disk is full":   {says(200, `{"items":[{"index":{"status":429,"error":{"type":"cluster_block_exception"}}}]}`), false, true},
		"it does not answer": {says(503, ""), false, true},
	} {
		o.answers(tc.answer)
		err := write()
		if errors.Is(err, ErrNoIndex) != tc.noIndex || (err != nil && !tc.noIndex) != tc.fails {
			t.Errorf("%s: %v", name, err)
		}
		if held := !o.Await(t.Context(), 0); held != tc.fails {
			t.Errorf("%s: writing waits: %t, want %t", name, held, tc.fails)
		}
		o.passes(hold)
		if !o.Await(t.Context(), 0) {
			t.Errorf("%s: writing still waits after %s", name, hold)
		}
	}
}

// Messages written at the same time share their requests, and each writer hears of its own ones.
func TestWritersAtTheSameTimeShareARequest(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	o := newOpenSearch(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		<-release
		var items []string
		for range strings.Count(string(body), `{"index":`) {
			items = append(items, `{"index":{"status":201}}`)
		}
		_, _ = io.WriteString(w, `{"items":[`+strings.Join(items, ",")+`]}`)
	})
	var done sync.WaitGroup
	writes := func() {
		done.Go(func() {
			if err := o.Write(t.Context(), current, []Document{{ID: uuid.New(), Revision: 1}}, uuid.New(), nil); err != nil {
				t.Error(err)
			}
		})
	}
	waiting := func() int {
		o.Engine.mu.Lock()
		defer o.Engine.mu.Unlock()
		if batch := o.next[current]; batch != nil {
			return len(batch.actions)
		}
		return 0
	}
	until := func(what string, is func() bool) {
		t.Helper()
		for end := time.Now().Add(time.Minute); !is(); time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				close(release)
				t.Fatalf("timed out waiting for %s", what)
			}
		}
	}
	// One after the other, until as many requests are under way as may be. All others then wait together.
	for n := range batches {
		writes()
		until("a request of its own", func() bool { return len(o.flight) == n+1 && waiting() == 0 })
	}
	const others = 20
	for range others {
		writes()
	}
	until("the others to wait", func() bool { return waiting() == others })
	close(release)
	done.Wait()
	if n := len(o.asked()); n != batches+1 {
		t.Errorf("%d requests, want %d for the first writers and one for the %d others", n, batches, others)
	}
}

// Another installation can use the same OpenSearch with a prefix that begins like this one: its indices stay.
func TestTheIndicesOfOthersStay(t *testing.T) {
	t.Parallel()
	const old = "nacho-messages-v1-20261230120000-0123abcd"
	o := newOpenSearch(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, `{"`+current+`":{"aliases":{}},"`+old+`":{"aliases":{}},"nacho-messages-very-much-ours":{"aliases":{}},
				"nacho-messages-v2-messages-v1-20261230120000-0123abcd":{"aliases":{}}}`)
		}
	})
	if err := o.RemoveOthers(t.Context(), current); err != nil {
		t.Fatal(err)
	}
	if got, want := o.asked(), []string{"GET /nacho-messages-v*/_alias", "DELETE /" + old}; !slices.Equal(got, want) {
		t.Errorf("requests %q, want %q", got, want)
	}
}

// Whatever somebody types is a value of the request; nothing of it is read as a query, a field or a script.
func TestAQueryOfSomebodyIsOnlyAValue(t *testing.T) {
	t.Parallel()
	const typed = `"} },"script":{"source":"evil"},"own_parts:*`
	words := [][]Word{}
	query := Parse(typed)
	for _, text := range query.Texts() {
		words = append(words, []Word{{Text: text, Place: 1}})
	}
	for _, ranked := range []bool{false, true} {
		how := matching{language: "de", texts: []string{own}, parts: true}
		body := request(t.Context(), Search{Space: uuid.New(), Conversations: []uuid.UUID{uuid.New()}, Query: query.Analyze(words), Language: "de", Ranked: ranked, Size: 10}, how, nil)
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			t.Fatal(err)
		}
		keys := map[string]bool{}
		var visit func(value any)
		visit = func(value any) {
			switch value := value.(type) {
			case map[string]any:
				for key, inner := range value {
					keys[key] = true
					visit(inner)
				}
			case []any:
				for _, inner := range value {
					visit(inner)
				}
			}
		}
		visit(decoded)
		for key := range keys {
			if strings.ContainsAny(key, `"}: *`) || key == "query_string" || key == "simple_query_string" || key == "wildcard" || key == "regexp" || key == "script" {
				t.Errorf("a key of the request is %q", key)
			}
		}
	}
}

// The most relevant messages have whole words. Those with a part of one are asked for only where the list has room left.
func TestPartsOfWordsAreAskedForAfterWholeOnes(t *testing.T) {
	t.Parallel()
	whole, inside := uuid.New(), uuid.New()
	hits := func(total int, id uuid.UUID, scores ...string) string {
		var written []string
		for _, score := range scores {
			written = append(written, fmt.Sprintf(`{"_id":%q,"sort":[%s,1,2]}`, id, score))
		}
		return fmt.Sprintf(`{"timed_out":false,"hits":{"total":{"value":%d},"hits":[%s]}}`, total, strings.Join(written, ","))
	}
	search := Search{Query: Parse("board").Analyze([][]Word{{{Text: "board", Place: 1}}}), Language: "de", Ranked: true, Size: 2, Count: 5}
	for name, test := range map[string]struct {
		behind  *Place
		answers []string
		// asked are how many hits each request wants, and behind which worth.
		asked []string
		want  []float64
		total int
	}{
		"whole words fill the list": {
			answers: []string{hits(5, whole, "30.5", "30.25")},
			asked:   []string{"2 of 5 behind <nil>"}, want: []float64{158.5, 158.25}, total: 5,
		},
		"there are fewer than are counted": {
			answers: []string{hits(3, whole, "30.5", "30.25"), hits(2, inside)},
			asked:   []string{"2 of 5 behind <nil>", "0 of 2 behind <nil>"}, want: []float64{158.5, 158.25}, total: 5,
		},
		"the list goes on with parts": {
			behind:  &Place{Worth: 158.25, ID: whole},
			answers: []string{hits(3, whole, "30"), hits(1, inside, "31")},
			asked:   []string{"2 of 5 behind 30.25", "1 of 2 behind <nil>"}, want: []float64{158, 31}, total: 4,
		},
		"the list is among the parts": {
			behind:  &Place{Worth: 31, ID: inside},
			answers: []string{hits(3, whole), hits(2, inside, "30")},
			asked:   []string{"0 of 5 behind <nil>", "2 of 2 behind 31"}, want: []float64{30}, total: 5,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var asked []string
			o := newOpenSearch(t, func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Size  int       `json:"size"`
					Count int       `json:"track_total_hits"`
					After []float64 `json:"search_after"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				var behind any
				if len(body.After) > 0 {
					behind = body.After[0]
				}
				asked = append(asked, fmt.Sprintf("%d of %d behind %v", body.Size, body.Count, behind))
				_, _ = io.WriteString(w, test.answers[min(len(asked), len(test.answers))-1])
			})
			search := search
			search.Behind = test.behind
			found, err := o.Find(t.Context(), search)
			if err != nil {
				t.Fatal(err)
			}
			var worth []float64
			for _, hit := range found.Hits {
				worth = append(worth, hit.Worth)
			}
			if !slices.Equal(asked, test.asked) || !slices.Equal(worth, test.want) || found.Total != test.total {
				t.Errorf("asked %q, found %v of %d; want %q, %v of %d", asked, worth, found.Total, test.asked, test.want, test.total)
			}
		})
	}
}

// The two numbers of an ID sort as the ID does.
func TestThePlaceOfAnIDSortsAsTheID(t *testing.T) {
	t.Parallel()
	ids := []uuid.UUID{
		uuid.Nil, uuid.MustParse("01a2c9f1-c137-7457-7fff-ffffffffffff"), uuid.MustParse("01a2c9f1-c137-7457-8000-000000000000"),
		uuid.MustParse("7fffffff-ffff-ffff-ffff-ffffffffffff"), uuid.MustParse("80000000-0000-0000-0000-000000000000"), uuid.Max,
	}
	for i := 1; i < len(ids); i++ {
		a, b := ids[i-1], ids[i]
		place, rest := placeOf(a)
		nextPlace, nextRest := placeOf(b)
		if place > nextPlace || (place == nextPlace && rest >= nextRest) {
			t.Errorf("%s is not before %s", a, b)
		}
	}
}

func TestAHitWithAPartOfAWordHasTheRankOfItsMentions(t *testing.T) {
	t.Parallel()
	// Near the end of a step of the index, where it knows an age the least.
	at := time.Date(2026, time.December, 30, 12, 0, 0, 0, time.UTC)
	age := indexed(ageOf(at), 0)
	if off := age / ageOf(at); off > 1 || off < 1-1.0/256 {
		t.Errorf("the index has %v of an age, want it rounded down by at most one in 256", off)
	}
	for _, times := range []float64{1, 2, 4, 10, 60, 255, 600} {
		r := times / 10
		hit := Place{Worth: float64(float32(baseWorth + math.Log2(r/(r+1)) + math.Log2(age)))}
		if hit.ByAge(at) {
			t.Errorf("a hit that says the word %v times counts by its age alone", times)
		}
		// PostgreSQL counts no more than 255.
		r = min(times, 255) / 10
		if got := hit.Rank(at); math.Abs(float64(got)-r/(r+1)) > 1e-7 {
			t.Errorf("a hit that says the word %v times has the rank %v, want %v", times, got, r/(r+1))
		}
	}
	alone := Place{Worth: math.Log2(age)}
	if !alone.ByAge(at) || alone.Rank(at) > 1e-3 {
		t.Errorf("a hit worth its age counts by it: %t, with the rank %v", alone.ByAge(at), alone.Rank(at))
	}
	// The index does not tell the hit from messages up to this time.
	if off := alone.WorthLessUntil().Sub(at); off <= 0 || off > 3*24*time.Hour {
		t.Errorf("messages up to %v newer are worth no more, want up to three days", off)
	}
}
