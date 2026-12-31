//go:build integration

package chat_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// The index of the search engine (docs/specification.md 5.11): what is written to it and when, who builds it, and what
// becomes of a search when it is not there.

// inIndex is what the index itself finds for a word in these conversations, without PostgreSQL having a say.
func inIndex(t *testing.T, d *apptest.Domain, space openapi.Space, word string, conversations ...uuid.UUID) []uuid.UUID {
	t.Helper()
	d.ShowIndex(t)
	found, err := d.Deps.SearchEngine.Find(t.Context(), searchengine.Search{
		Space: space.Id, Conversations: conversations, Language: "en", Size: 100,
		Query: searchengine.Parse(word).Analyze([][]searchengine.Word{{{Text: word, Place: 1}}}),
	})
	if err != nil {
		t.Fatalf("the index searches %q: %v", word, err)
	}
	ids := make([]uuid.UUID, len(found.Hits))
	for i, hit := range found.Hits {
		ids[i] = hit.ID
	}
	return ids
}

// words is one word by itself, as PostgreSQL hands it to the index.
func words(word string) []searchengine.Word { return []searchengine.Word{{Text: word, Place: 1}} }

// indexName is the index PostgreSQL knows.
func indexName(t *testing.T, d *apptest.Domain) (name string) {
	t.Helper()
	if err := d.Owner(t).QueryRow(t.Context(), "select coalesce(index_name, '') from search_engine").Scan(&name); err != nil {
		t.Fatal(err)
	}
	return name
}

// tells reports whether the answer of a search came from the engine, by who finds the message.
func tells(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, words string) (texts []string, partsOfWords bool) {
	t.Helper()
	list, err := d.Chat.SearchMessages(t.Context(), who.Principal(), space.Id, words, chat.SearchFilter{}, nil, nil, nil)
	if err != nil {
		t.Fatalf("%s searches %q: %v", who.Name, words, err)
	}
	for _, hit := range list.Items {
		texts = append(texts, hit.Message.Body)
	}
	return texts, list.PartsOfWords
}

// What is deleted, edited, expired, taken off a message or removed with its channel, its space or its original is gone
// from the index as well, once the jobs of the change have run.
func TestNothingOfWhatIsGoneStaysInTheIndex(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme, gone := d.Space(t, ada, "acme"), d.Space(t, ada, "gone")
	general, doomed, away := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "doomed"), d.MainChannel(t, ada, gone)
	d.Index(t)

	deleted := d.Say(t, ada, acme, general.Id, "the harvest is deleted")
	edited := d.Say(t, ada, acme, general.Id, "the harvest is edited")
	expired := d.Say(t, ada, acme, general.Id, "the harvest expires")
	filed := d.Say(t, ada, acme, general.Id, "with a file")
	file := putFile(t, d, acme, filed, 0, "harvest.pdf", "application/pdf", "released")
	d.Say(t, ada, acme, doomed.Id, "the harvest goes with its channel")
	original := d.Say(t, ada, acme, general.Id, "the harvest is passed on")
	copied := forward(t, d, ada, acme, general.Id, original.Id, "look")
	d.Say(t, ada, gone, away.Id, "the harvest goes with its space")
	kept := d.Say(t, ada, acme, general.Id, "the harvest stays")
	d.Index(t)
	if got := inIndex(t, d, acme, "harvest", general.Id, doomed.Id); len(got) != 8 {
		t.Fatalf("at first the index finds %d messages, want 8", len(got))
	}
	if got := inIndex(t, d, gone, "harvest", away.Id); len(got) != 1 {
		t.Fatalf("at first the index finds %d messages of the other space, want 1", len(got))
	}
	index := indexName(t, d)

	for _, message := range []openapi.Message{deleted, original} {
		if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id); err != nil {
			t.Fatal(err)
		}
	}
	edits(t, d, ada, acme, edited, "nothing is left")
	if err := d.Chat.DeleteFile(t.Context(), ada.Principal(), acme.Id, file); err != nil {
		t.Fatal(err)
	}
	keeps(t, d, acme, 30, 30)
	saidBefore(t, d, 40*day, expired)
	expires(t, d, acme)
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	purge := &river.Job[chat.PurgeArgs]{JobRow: &rivertype.JobRow{ID: 1}, Args: chat.PurgeArgs{SpaceID: acme.Id, ConversationID: doomed.Id}}
	if err := chat.NewPurgeWorker(d.Tenants, d.Jobs).Work(t.Context(), purge); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", gone.Id)
	removal := &river.Job[spaces.RemovalArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}, Args: spaces.RemovalArgs{SpaceID: gone.Id}}
	if err := spaces.NewRemovalWorker(d.Tenants, d.Jobs).Work(t.Context(), removal); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from messages where space_id = $1 or conversation_id = $2", gone.Id, doomed.Id); n != 0 {
		t.Fatalf("%d messages are left in PostgreSQL: the test shows nothing otherwise", n)
	}

	d.WriteIndex(t)
	if got := inIndex(t, d, acme, "harvest", general.Id, doomed.Id); !slices.Equal(got, []uuid.UUID{kept.Id}) {
		t.Errorf("afterwards the index finds %v, want only %v", got, kept.Id)
	}
	if got := inIndex(t, d, gone, "harvest", away.Id); len(got) != 0 {
		t.Errorf("the index still finds %v of the space that is gone", got)
	}
	if got := inIndex(t, d, acme, "look", general.Id); !slices.Equal(got, []uuid.UUID{copied.Id}) {
		t.Errorf("the comment above what is gone is found in %v, want %v", got, copied.Id)
	}
	if again := indexName(t, d); again != index {
		t.Errorf("the index was built anew, as %s after %s: the test shows nothing", again, index)
	}
}

// Jobs run in any order, and more than once: the index keeps the latest text of a message, and none of a deleted one.
func TestJobsInAnyOrderLeaveTheLatestTextInTheIndex(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	d.Index(t)
	edited, deleted := d.Say(t, ada, acme, general.Id, "first"), d.Say(t, ada, acme, general.Id, "first")
	// A job that read the messages before the changes, and writes them after everybody else.
	late := make([]searchengine.Document, 0, 2)
	for _, message := range []openapi.Message{edited, deleted} {
		text := searchengine.Text{Written: "first", German: words("first"), English: words("first")}
		late = append(late, searchengine.Document{
			ID: message.Id, Space: acme.Id, Conversation: general.Id, Author: message.Author.Id, At: message.CreatedAt, Revision: int32(message.Revision), Own: text,
		})
	}
	jobs := d.IndexJobs(t)
	edits(t, d, ada, acme, edited, "second")
	edits(t, d, ada, acme, edited, "third")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, deleted.Id); err != nil {
		t.Fatal(err)
	}
	jobs = append(jobs, d.IndexJobs(t)...)
	slices.Reverse(jobs)
	worker := chat.NewSearchWriteWorker(d.Chat)
	for _, job := range jobs {
		if err := worker.Work(t.Context(), job); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Deps.SearchEngine.Write(t.Context(), indexName(t, d), late, acme.Id, nil); err != nil {
		t.Fatal(err)
	}
	for word, want := range map[string][]uuid.UUID{"first": {}, "second": {}, "third": {edited.Id}} {
		if got := inIndex(t, d, acme, word, general.Id); !slices.Equal(got, want) {
			t.Errorf("the index finds %v for %q, want %v", got, word, want)
		}
	}
}

// The engine says which messages match, and PostgreSQL who may read them: whatever the index holds that is wrong or out of
// date, nobody finds what they may not read, and what they find looks the same.
func TestASearchShowsNothingPostgreSQLDoesNotAllow(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada, bob, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember := d.Join(t, ada, acme, bob)
	general, side := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "side")
	secret, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: new(true)})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, side.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	d.Say(t, ada, acme, general.Id, "The dashboard for everybody")
	doomed := d.Say(t, ada, acme, general.Id, "The dashboard that is deleted")
	d.Say(t, ada, acme, side.Id, "The dashboard on the side")
	hidden := d.Say(t, ada, acme, secret.Id, "The secret dashboard")
	theirs := d.Say(t, eve, globex, d.MainChannel(t, eve, globex).Id, "The dashboard of globex")
	d.Index(t)

	finds := func(when string, want ...string) {
		t.Helper()
		for _, words := range []string{"dash", "dashboard"} {
			if got, parts := tells(t, d, bob, acme, words); !slices.Equal(got, want) || !parts {
				t.Errorf("%s bob finds %q for %q (with the engine: %t), want %q", when, got, words, parts, want)
			}
		}
	}
	finds("at first", "The dashboard on the side", "The dashboard that is deleted", "The dashboard for everybody")
	// Gone from one moment to the next, before any job.
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	finds("after a deletion", "The dashboard on the side", "The dashboard for everybody")
	if err := d.Chat.RemoveConversationMember(t.Context(), ada.Principal(), acme.Id, side.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	finds("taken out of a channel", "The dashboard for everybody")
	// An index that says of messages that they stand in the main channel of acme: one of a private channel, one of another
	// space, one that nobody ever wrote.
	var wrong []searchengine.Document
	for _, id := range []uuid.UUID{hidden.Id, theirs.Id, uuid.Must(uuid.NewV7())} {
		text := searchengine.Text{Written: "dashboard", German: words("dashboard"), English: words("dashboard")}
		wrong = append(wrong, searchengine.Document{ID: id, Space: acme.Id, Conversation: general.Id, Author: bobMember.Id, At: time.Now(), Revision: 1000, Own: text})
	}
	if err := d.Deps.SearchEngine.Write(t.Context(), indexName(t, d), wrong, acme.Id, nil); err != nil {
		t.Fatal(err)
	}
	if got := inIndex(t, d, acme, "dashboard", general.Id); len(got) < len(wrong)+1 {
		t.Fatalf("the index finds %d messages: the test shows nothing otherwise", len(got))
	}
	finds("whatever the index says", "The dashboard for everybody")
}

// failingEngine stands before the engine of the test run and fails as it is told.
type failingEngine struct {
	*httptest.Server
	mode     atomic.Pointer[string]
	requests atomic.Int64
	// meanwhile is done before each request is answered, if there is anything.
	meanwhile atomic.Pointer[func()]
}

const (
	engineAnswers = "answers"
	engineRefuses = "refuses"
	engineHangs   = "hangs"
	engineBreaks  = "breaks off"
	// engineForgets refuses the number of a look (searchengine.Engine.Note) and nothing else.
	engineForgets = "forgets"
	// engineIsFull makes no new index and does everything else.
	engineIsFull = "is full"
)

func newFailingEngine(t *testing.T) *failingEngine {
	t.Helper()
	address, err := url.Parse(os.Getenv("NACHO_TEST_OPENSEARCH_URL"))
	if err != nil {
		t.Fatal(err)
	}
	f := &failingEngine{}
	f.is(engineAnswers)
	stopped := make(chan struct{})
	forwards := httputil.NewSingleHostReverseProxy(address)
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests.Add(1)
		if meanwhile := f.meanwhile.Load(); meanwhile != nil {
			(*meanwhile)()
		}
		mode := *f.mode.Load()
		if mode == engineForgets && !strings.HasSuffix(r.URL.Path, "/_mapping") ||
			mode == engineIsFull && (r.Method != http.MethodPut || strings.Contains(r.URL.Path[1:], "/")) {
			mode = engineAnswers
		}
		switch mode {
		case engineRefuses, engineForgets, engineIsFull:
			http.Error(w, `{"error":{"type":"cluster_block_exception","reason":"no"},"status":503}`, http.StatusServiceUnavailable)
		case engineHangs:
			_, _ = io.Copy(io.Discard, r.Body)
			select {
			case <-r.Context().Done():
			case <-stopped:
			}
		case engineBreaks:
			panic(http.ErrAbortHandler)
		default:
			forwards.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(f.Close)
	t.Cleanup(func() { close(stopped) })
	return f
}

func (f *failingEngine) is(mode string) { f.mode.Store(&mode) }

// Whatever is wrong with the engine, a search costs a second at the most and the parts of words, the next one asks
// PostgreSQL at once, and nobody who writes a message notices anything.
func TestASearchGoesOnWithoutTheEngine(t *testing.T) {
	t.Parallel()
	for _, mode := range []string{engineRefuses, engineHangs, engineBreaks} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			engine := newFailingEngine(t)
			d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
			ada := d.Person(t, "ada")
			acme := d.Space(t, ada, "acme")
			general := d.MainChannel(t, ada, acme)
			d.Say(t, ada, acme, general.Id, "The board meets")
			d.Say(t, ada, acme, general.Id, "The dashboard is red")
			d.Index(t)
			if got, parts := tells(t, d, ada, acme, "board"); len(got) != 2 || !parts {
				t.Fatalf("with the engine ada finds %q", got)
			}

			engine.is(mode)
			begun := time.Now()
			got, parts := tells(t, d, ada, acme, "board")
			// A second for the engine, and what PostgreSQL and a busy machine take.
			if took := time.Since(begun); took > 5*time.Second {
				t.Errorf("the search that found out took %s", took)
			}
			if !slices.Equal(got, []string{"The board meets"}) || parts {
				t.Errorf("without the engine ada finds %q, parts of words: %t", got, parts)
			}
			asked := engine.requests.Load()
			d.Say(t, ada, acme, general.Id, "The board is back")
			if got, _ := tells(t, d, ada, acme, "board"); len(got) != 2 {
				t.Errorf("the next search finds %q", got)
			}
			if again := engine.requests.Load(); again != asked {
				t.Errorf("the next search asked the engine again, %d times", again-asked)
			}
		})
	}
}

// An engine that was away is asked again, without a restart, once everything that was written meanwhile is in its index;
// how far the index is behind is the time the oldest of it has waited.
func TestTheEngineIsAskedAgainOnceItHasCaughtUp(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	d.Index(t)
	look := func() {
		t.Helper()
		chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	}

	engine.is(engineRefuses)
	look()
	d.Say(t, ada, acme, general.Id, "The dashboard is red")
	asked := engine.requests.Load()
	if got, parts := tells(t, d, ada, acme, "dashboard"); len(got) != 1 || parts || engine.requests.Load() != asked {
		t.Errorf("while the engine is known to be away ada finds %q, parts of words: %t", got, parts)
	}
	// The message has waited for a while.
	if _, err := d.Owner(t).Exec(t.Context(), "update river.river_job set created_at = now() - interval '7 minutes' where kind = 'search_write'"); err != nil {
		t.Fatal(err)
	}
	if delay, err := chat.SearchEngineDelay(t.Context(), d.Deps.Pool, time.Now()); err != nil || delay < 419 || delay > 480 {
		t.Errorf("the index is %f seconds behind, %v", delay, err)
	}
	engine.is(engineAnswers)
	look()
	if _, parts := tells(t, d, ada, acme, "dash"); parts {
		t.Error("the engine is asked although it lacks a message from minutes ago")
	}
	d.WriteIndex(t)
	d.ShowIndex(t)
	if got, parts := tells(t, d, ada, acme, "dash"); len(got) != 1 || !parts {
		t.Errorf("once the engine has caught up ada finds %q, parts of words: %t", got, parts)
	}
	if delay, err := chat.SearchEngineDelay(t.Context(), d.Deps.Pool, time.Now()); err != nil || delay != 0 {
		t.Errorf("the index is still %f seconds behind, %v", delay, err)
	}
}

// Without a complete index, it is behind for as long as building it has made no progress; one that has just got its search
// engine has had nothing to build before.
func TestABuildingThatStandsStillIsBehind(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	d.SQL(t, "update search_engine set index_name = null, complete = false, progressed_at = now() - interval '1 year', earliest = now() - interval '1 year'")
	delay := func(started time.Time) time.Duration {
		t.Helper()
		seconds, err := chat.SearchEngineDelay(t.Context(), d.Deps.Pool, started)
		if err != nil {
			t.Fatal(err)
		}
		return time.Duration(seconds * float64(time.Second)).Round(time.Minute)
	}
	if got := delay(time.Now()); got != 0 {
		t.Errorf("an installation that has just got its search engine is %s behind", got)
	}
	if got := delay(time.Now().Add(-20 * time.Minute)); got != 20*time.Minute {
		t.Errorf("after 20 minutes without an index it is %s behind", got)
	}
	d.SQL(t, "update search_engine set progressed_at = now() - interval '5 minutes'")
	if got := delay(time.Now().Add(-time.Hour)); got != 5*time.Minute {
		t.Errorf("5 minutes after the last progress it is %s behind", got)
	}
	d.SQL(t, "update search_engine set earliest = now() + interval '5 minutes'")
	if got := delay(time.Now().Add(-time.Hour)); got != 0 {
		t.Errorf("before the first index may begin it is %s behind", got)
	}
}

// An index that is out of date goes before the new one is made. Where none can be made, the installation is behind from the
// first attempt on, and the next ones do not begin to count anew.
func TestAnIndexThatCannotBeReplacedIsBehind(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	d.Index(t)
	delay := func() time.Duration {
		t.Helper()
		seconds, err := chat.SearchEngineDelay(t.Context(), d.Deps.Pool, time.Now().Add(-time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		return time.Duration(seconds * float64(time.Second)).Round(time.Minute)
	}
	tries := func() {
		t.Helper()
		job := &river.Job[chat.SearchEngineArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}}
		if err := chat.NewSearchEngineWorker(d.Chat).Work(t.Context(), job); err == nil {
			t.Fatal("an index is made: the test shows nothing otherwise")
		}
	}
	d.SQL(t, "update search_engine set layout = $1, progressed_at = now() - interval '1 year', earliest = now() - interval '1 year'", searchengine.Layout-1)
	engine.is(engineIsFull)
	tries()
	if got := delay(); got != 0 {
		t.Errorf("right after the index is gone it is %s behind", got)
	}
	d.SQL(t, "update search_engine set progressed_at = progressed_at - interval '20 minutes'")
	tries()
	if got := delay(); got != 20*time.Minute {
		t.Errorf("20 minutes later it is %s behind", got)
	}
	engine.is(engineAnswers)
	d.Index(t)
	if got := delay(); got != 0 {
		t.Errorf("with a new index it is %s behind", got)
	}
}

// A job that the engine keeps waiting for longer than it may take comes back: a failure would give it up one day, and its
// message would be missing for good.
func TestWritingThatTakesTooLongComesBack(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	d.Index(t)
	d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "The dashboard is red")
	engine.is(engineHangs)
	for _, job := range d.IndexJobs(t) {
		short, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		err := chat.NewSearchWriteWorker(d.Chat).Work(short, job)
		cancel()
		if snooze := (&river.JobSnoozeError{}); !errors.As(err, &snooze) {
			t.Errorf("the job ends with %v", err)
		}
	}
}

// An index nobody looked after for a while has lost messages, also where the engine has not answered for as long: looking
// at one that does not answer does not make up for that.
func TestAnIndexNobodyLookedAfterStaysOne(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	d.Index(t)
	before := indexName(t, d)
	engine.is(engineRefuses)
	chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	d.SQL(t, "update search_engine set looked_at = now() - interval '10 minutes'")
	d.LookAfterIndex(t)
	if n := d.Count(t, "select count(*) from search_engine where looked_at > now() - interval '1 minute'"); n != 1 {
		t.Error("nobody has looked after an index whose engine is away for a while")
	}
	d.SQL(t, "update search_engine set looked_at = now() - interval '16 minutes'")
	d.LookAfterIndex(t)
	engine.is(engineAnswers)
	chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	d.LookAfterIndex(t)
	if after := indexName(t, d); after == before {
		t.Error("the index that nobody looked after is used again")
	}
}

// A look that only PostgreSQL has noted, however often that happens, makes no good index one that has to be built anew.
func TestALookTheIndexDidNotNoteCostsNothing(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	d.Index(t)
	before := indexName(t, d)
	engine.is(engineForgets)
	for range 3 {
		err := chat.NewSearchEngineWorker(d.Chat).Work(t.Context(), &river.Job[chat.SearchEngineArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}})
		if err == nil {
			t.Fatal("the look was noted: the test shows nothing")
		}
	}
	engine.is(engineAnswers)
	d.LookAfterIndex(t)
	if after := indexName(t, d); after != before {
		t.Errorf("the index is built anew, as %s after %s", after, before)
	}
}

// Whoever changed a message before there was an index may not have seen that one was begun, and commits later. Building
// waits for all of them, also for whoever began to write while the index was entered in the database.
func TestBuildingWaitsForWhoeverWasWriting(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	one, two := d.Say(t, ada, acme, general.Id, "early"), d.Say(t, ada, acme, general.Id, "early")
	begin := func(statement string, args ...any) pgx.Tx {
		t.Helper()
		// Each on a connection of its own: one holds a single transaction.
		tx, err := d.Database.Owner(t).Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
		if changed, err := tx.Exec(t.Context(), statement, args...); err != nil || changed.RowsAffected() != 1 {
			t.Fatalf("%s: %d rows, %v", statement, changed.RowsAffected(), err)
		}
		return tx
	}
	// As the service does it: whoever has changed a message asks whether there is an index, and hears that there is none.
	edit := func(message openapi.Message) pgx.Tx {
		t.Helper()
		tx := begin("update messages set body = 'late' where id = $1", message.Id)
		var kept bool
		if err := tx.QueryRow(t.Context(), "select index_name is not null from search_engine").Scan(&kept); err != nil || kept {
			t.Fatalf("there is an index already: the test shows nothing otherwise (%v)", err)
		}
		return tx
	}
	// Whoever writes something else, or only reads, as a backup does, holds nothing up, however long it takes.
	begin("update accounts set locale = locale where id = $1", ada.AccountID)
	begin("select 1 from search_engine")
	before := edit(one)
	holds := begin("select 1 from search_engine for update")
	chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	built := make(chan struct{})
	go func() {
		defer close(built)
		d.LookAfterIndex(t)
	}()
	apptest.Eventually(t, "the job enters its index", func() bool {
		return d.Count(t, "select count(*) from pg_locks where not granted and pid in (select pid from pg_stat_activity where datname = current_database())") > 0
	})
	meanwhile := edit(two)
	if err := holds.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, tx := range []pgx.Tx{before, meanwhile} {
		select {
		case <-built:
			t.Fatal("the index is built although somebody still writes")
		case <-time.After(time.Second):
		}
		if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	<-built
	if got := inIndex(t, d, acme, "late", general.Id); len(got) != 2 {
		t.Errorf("the index has %d of the 2 messages that were written while it began", len(got))
	}
}

// Whenever the index is not what it has to be, the job that looks after it builds a new one from PostgreSQL, and nobody
// has to do anything.
func TestAnIndexThatIsNotRightIsBuiltAnew(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	d.Index(t)
	said, left := 0, ""
	for _, tc := range []struct {
		name   string
		breaks func(index string) error
		kept   bool
		// waits is a case after which searches do not go to the index yet.
		waits bool
	}{
		{name: "nothing happened", breaks: func(string) error { return nil }, kept: true},
		{name: "another index was left", breaks: func(string) error {
			var err error
			left, err = d.Deps.SearchEngine.Create(t.Context())
			return err
		}, kept: true},
		{name: "the index is gone", breaks: func(string) error { return d.Deps.SearchEngine.RemoveOthers(t.Context(), "") }},
		{name: "it has the layout of an earlier release", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set layout = $1", searchengine.Layout-1)
			return err
		}},
		{name: "it has that of a newer release whose pods are there", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set layout = $1", searchengine.Layout+1)
			return err
		}, kept: true, waits: true},
		{name: "the newer release was taken back", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set looked_at = now() - interval '16 minutes'")
			return err
		}},
		{name: "a part of it is missing", breaks: func(index string) error {
			testenv.LoseShards(t, index)
			return nil
		}, kept: true, waits: true},
		{name: "that part stays away", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set looked_at = looked_at - interval '16 minutes'")
			return err
		}},
		{name: "the prefix is another one", breaks: func(index string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set index_name = 'other' || index_name")
			return err
		}},
		{name: "nobody looked after it for a while", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set looked_at = now() - interval '16 minutes'")
			return err
		}},
		{name: "the database came back from an earlier time", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set looks = looks - 1")
			return err
		}},
		{name: "the index came back from an earlier time", breaks: func(string) error {
			_, err := d.Owner(t).Exec(t.Context(), "update search_engine set looks = looks + 2")
			return err
		}},
	} {
		before := indexName(t, d)
		if err := tc.breaks(before); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		d.LookAfterIndex(t)
		after := indexName(t, d)
		if (before == after) != tc.kept {
			t.Errorf("%s: the index is %s after %s", tc.name, after, before)
		}
		if tc.waits {
			continue
		}
		for _, other := range []string{before, left} {
			if other == "" || other == after {
				continue
			}
			if found, err := d.Deps.SearchEngine.Inspect(t.Context(), other); err != nil || found.Writable {
				t.Errorf("%s: the index %s is still there, %v", tc.name, other, err)
			}
		}
		said++
		d.Say(t, ada, acme, general.Id, fmt.Sprintf("dashboard %d", said))
		d.WriteIndex(t)
		d.ShowIndex(t)
		if got, parts := tells(t, d, ada, acme, "dash"); len(got) != said || !parts {
			t.Errorf("%s: afterwards ada finds %d of %d messages, parts of words: %t", tc.name, len(got), said, parts)
		}
	}
}

// An installation that gives up its search engine queues nothing for it any more; one that gets it back gets an index with
// everything said meanwhile.
func TestAnInstallationGivesUpItsSearchEngine(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	d.Index(t)
	d.Say(t, ada, acme, general.Id, "dashboard before")
	if n := len(d.IndexJobs(t)); n != 1 {
		t.Fatalf("%d jobs for one message", n)
	}

	without := databaseSearch(d)
	job := &river.Job[chat.SearchEngineArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}}
	if err := chat.NewSearchEngineWorker(without).Work(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	if name := indexName(t, d); name != "" {
		t.Errorf("PostgreSQL still knows the index %s", name)
	}
	d.Say(t, ada, acme, general.Id, "dashboard meanwhile")
	if n := len(d.IndexJobs(t)); n != 1 {
		t.Errorf("%d jobs wait for an engine that is gone", n)
	}
	// What was queued before ends as well.
	for _, job := range d.IndexJobs(t) {
		if err := chat.NewSearchWriteWorker(without).Work(t.Context(), job); err != nil {
			t.Fatal(err)
		}
	}
	d.Index(t)
	if got, parts := tells(t, d, ada, acme, "dash"); len(got) != 2 || !parts {
		t.Errorf("with a new engine ada finds %q, parts of words: %t", got, parts)
	}
}

// People go on writing, editing and deleting while the index is built, by the jobs as the worker runs them: afterwards it
// holds what PostgreSQL holds.
func TestAnIndexIsBuiltWhilePeopleWrite(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngine(t))
	ada := d.Person(t, "ada")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, ada, "globex")
	general, other := d.MainChannel(t, ada, acme), d.MainChannel(t, ada, globex)
	wrote(t, d, ada, acme, general.Id, "an old dashboard", 1, 3000)
	wrote(t, d, ada, globex, other.Id, "an old dashboard", 3001, 3010)
	d.StartWorker(t)
	watching, stop := context.WithCancel(t.Context())
	defer stop()
	go chat.WatchSearchEngine(watching, d.Deps.Pool, d.Deps.SearchEngine)

	write := func(round int) {
		t.Helper()
		for i := range 40 {
			message := d.Say(t, ada, acme, general.Id, fmt.Sprintf("a new dashboard %d.%d", round, i))
			switch i % 4 {
			case 1:
				edits(t, d, ada, acme, message, "a changed keyboard")
			case 2:
				if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	complete := func(what, but string) {
		t.Helper()
		apptest.EventuallyWithin(t, time.Minute, what, func() bool {
			return indexName(t, d) != but && d.Count(t, "select count(*) from search_engine where complete") == 1 &&
				d.Count(t, "select count(*) from river.river_job where kind = 'search_write' and finalized_at is null") == 0 && d.Deps.SearchEngine.Ready()
		})
	}
	write(1)
	complete("an index with everything", "")
	// The index is lost while everybody writes. The next look would come within a minute.
	lost := indexName(t, d)
	if err := d.Deps.SearchEngine.RemoveOthers(t.Context(), ""); err != nil {
		t.Fatal(err)
	}
	write(2)
	if err := pgx.BeginFunc(t.Context(), d.Deps.Pool, func(tx pgx.Tx) error {
		_, err := d.Jobs.InsertTx(t.Context(), tx, chat.SearchEngineArgs{}, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	write(3)
	complete("a new index with everything", lost)
	for query, want := range map[string]int{
		"dash":     d.Count(t, "select count(*) from messages where space_id = $1 and body like '%dashboard%' and deleted_at is null", acme.Id),
		"keyboard": d.Count(t, "select count(*) from messages where space_id = $1 and body like '%keyboard%' and deleted_at is null", acme.Id),
	} {
		if err := d.Deps.SearchEngine.Refresh(t.Context()); err != nil {
			t.Fatal(err)
		}
		found, err := d.Deps.SearchEngine.Find(t.Context(), searchengine.Search{
			Space: acme.Id, Conversations: []uuid.UUID{general.Id}, Language: "en", Size: 1, Count: 10000,
			Query: searchengine.Parse(query).Analyze([][]searchengine.Word{{{Text: query, Place: 1}}}),
		})
		if err != nil || found.Total != want || want == 0 {
			t.Errorf("the index has %d messages with %q, PostgreSQL %d, %v", found.Total, query, want, err)
		}
	}
	if got, _ := tells(t, d, ada, globex, "dash"); len(got) != 10 {
		t.Errorf("the index has %d messages of the second space, want 10", len(got))
	}
}

// A list that the engine began goes on where it stopped when PostgreSQL has to go on with it, in both orders and
// whichever page it stopped at, and one that PostgreSQL began by relevance it also ends.
func TestAListGoesOnWhereTheOtherSearchStopped(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	// Of several words, the engine puts hits with a part of one in the order of their age, PostgreSQL those with a
	// beginning in that of their relevance. The last of these has only the end of a word, for PostgreSQL no hit.
	for i := range 5 {
		d.Say(t, ada, acme, general.Id, "red dashboard"+strings.Repeat(" and red dashboard", i%3*2))
	}
	d.Say(t, ada, acme, general.Id, "red balderdash")
	// Many are worth the same but for their age, which the index knows less exactly than PostgreSQL.
	for i := range 9 {
		d.Say(t, ada, acme, general.Id, "budget"+strings.Repeat(" and budget", max(i-5, 0)))
		d.Say(t, ada, acme, general.Id, "nothing of it")
	}
	// PostgreSQL finds the first of these for its beginning, the engine both as a part.
	d.Say(t, ada, acme, general.Id, "the budgetplan")
	d.Say(t, ada, acme, general.Id, "the holidaybudget")
	d.Index(t)
	turn := func(answers bool) {
		mode := engineRefuses
		if answers {
			mode = engineAnswers
		}
		engine.is(mode)
		chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	}
	page := func(query string, sort openapi.SearchSort, cursor *string) openapi.SearchResultList {
		t.Helper()
		limit := 2
		list, err := d.Chat.SearchMessages(t.Context(), ada.Principal(), acme.Id, query, chat.SearchFilter{}, &sort, cursor, &limit)
		if err != nil {
			t.Fatal(err)
		}
		return list
	}
	for _, tc := range []struct {
		query string
		// with and without are the hits with and without the parts in the middle and at the end of words.
		with, without int
	}{{"budget", 11, 10}, {"-budget", 17, 17}, {"red dash", 6, 5}} {
		for _, sort := range []openapi.SearchSort{openapi.Newest, openapi.Relevance} {
			for _, begins := range []bool{true, false} {
				for _, pages := range []int{1, 2, 3, 5} {
					name := fmt.Sprintf("%s, %s, begun by the engine: %t, %d pages", tc.query, sort, begins, pages)
					turn(begins)
					list := page(tc.query, sort, nil)
					if list.PartsOfWords != begins {
						t.Fatalf("%s: the first page comes from the engine: %t", name, list.PartsOfWords)
					}
					got := map[uuid.UUID]int{}
					for number := 1; ; number++ {
						for _, hit := range list.Items {
							got[hit.Message.Id]++
						}
						if list.NextCursor == nil {
							break
						}
						if number == pages {
							turn(!begins)
						}
						list = page(tc.query, sort, list.NextCursor)
						if sort == openapi.Relevance && !begins && list.PartsOfWords {
							t.Errorf("%s: the engine goes on with a list it cannot have begun", name)
						}
					}
					// What only the engine finds comes first, but for the one word by relevance: there it is the last hit of
					// the fifth page, and PostgreSQL goes on behind it with the beginning, which is older. Whoever answers there
					// decides.
					want := tc.without
					if begins && (sort == openapi.Newest || tc.query != "budget" || pages == 5) {
						want = tc.with
					}
					if len(got) != want {
						t.Errorf("%s: %d hits, want %d", name, len(got), want)
					}
					for id, times := range got {
						if times > 1 {
							t.Errorf("%s: %s comes %d times", name, id, times)
						}
					}
				}
			}
		}
	}
}

// handedOver pages through the hits of a search, the most relevant first: the engine answers the first pages, then
// PostgreSQL. It returns the hits in order and what each page said of there being more than are listed.
func handedOver(t *testing.T, d *apptest.Domain, engine *failingEngine, who *apptest.Person, space openapi.Space, query string, size, pages int) (hits []openapi.Message, truncated []bool) {
	t.Helper()
	turn := func(mode string) {
		engine.is(mode)
		chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	}
	turn(engineAnswers)
	defer turn(engineAnswers)
	sort := openapi.Relevance
	var cursor *string
	for number := 1; ; number++ {
		if number == pages+1 {
			turn(engineRefuses)
		}
		list, err := d.Chat.SearchMessages(t.Context(), who.Principal(), space.Id, query, chat.SearchFilter{}, &sort, cursor, &size)
		if err != nil {
			t.Fatal(err)
		}
		if list.PartsOfWords != (number <= pages) {
			t.Fatalf("%s: page %d of %d by the engine comes from it: %t", query, number, pages, list.PartsOfWords)
		}
		for _, hit := range list.Items {
			hits = append(hits, hit.Message)
		}
		truncated = append(truncated, list.Truncated)
		if cursor = list.NextCursor; cursor == nil {
			return hits, truncated
		}
	}
}

// Behind whichever hit the engine stops, PostgreSQL lists every hit it knows that has not been shown, and none twice, as
// long as both count the words of a message alike. Where they do not, as in a link, is in docs/specification.md 5.11.
func TestAListGoesOnBehindEveryHit(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	for _, text := range []string{
		"winery", "red dashboard", "red dash", "red dashboard, red dashboard, red dashboard", "the dashboard",
		// Only parts in the middle or at the end, once and more often.
		"balderdash", "balderdash, balderdash, balderdash, balderdash", "red balderdash", "wineries and wineries",
		strings.Repeat("balderdash ", 60), strings.Repeat("dashboard ", 60),
		"dashboard", "dashboards and dashboards", "red winery", "blue-dashboard", "dashing", "red wine, dashing",
	} {
		d.Say(t, ada, acme, general.Id, text)
	}
	d.Index(t)
	for _, query := range []string{
		"dash", "red dash", "winer or red dash", "red dash or winer", `"red wine" dash`, "red dash -wine", "blue-dash", "the dash",
	} {
		known, _ := handedOver(t, d, engine, ada, acme, query, 50, 0)
		all, _ := handedOver(t, d, engine, ada, acme, query, 50, 1)
		if len(known) == 0 || len(all) < len(known) {
			t.Fatalf("%s: PostgreSQL finds %q, the engine %q", query, textsOf(known), textsOf(all))
		}
		for shown := 1; shown < len(all); shown++ {
			got, _ := handedOver(t, d, engine, ada, acme, query, 1, shown)
			times := map[uuid.UUID]int{}
			for _, hit := range got {
				if times[hit.Id]++; times[hit.Id] == 2 {
					t.Errorf("%s: with %d by the engine, %q comes twice", query, shown, hit.Body)
				}
			}
			for _, hit := range known {
				if times[hit.Id] == 0 {
					t.Errorf("%s: with %d by the engine, %q is missing", query, shown, hit.Body)
				}
			}
		}
	}
}

// The last hit of a page is deleted after PostgreSQL has checked it and before the page is read. The list goes on behind
// it all the same: of several words among what is older, and where an "or" puts a single word before several, among all
// that has the several.
func TestAListGoesOnBehindAHitThatIsDeletedMeanwhile(t *testing.T) {
	t.Parallel()
	const rest = "red dashboard, still there"
	for query, texts := range map[string][]string{
		// The first and the last are said three times each, the middle one is what goes.
		"red dash":          {rest, "red dashboard", ""},
		"winer or red dash": {"", "winery", rest},
	} {
		t.Run(query, func(t *testing.T) {
			t.Parallel()
			engine := newFailingEngine(t)
			d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
			ada := d.Person(t, "ada")
			acme := d.Space(t, ada, "acme")
			general := d.MainChannel(t, ada, acme)
			say := func(times int, text string) (said []openapi.Message) {
				for range times {
					if text != "" {
						said = append(said, d.Say(t, ada, acme, general.Id, text))
					}
				}
				return said
			}
			remove := func(message openapi.Message) {
				if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id); err != nil {
					t.Error(err)
				}
			}
			search := func(cursor *string, size int) openapi.SearchResultList {
				sort := openapi.Relevance
				list, err := d.Chat.SearchMessages(t.Context(), ada.Principal(), acme.Id, query, chat.SearchFilter{}, &sort, cursor, &size)
				if err != nil {
					t.Fatal(err)
				}
				return list
			}
			say(3, texts[0])
			// As many as the engine is asked for at first. All but the last hit among them, the oldest, are gone before the
			// search, which the index does not know yet, so the engine is asked once more after the check.
			going := say(7, texts[1])
			say(3, texts[2])
			d.Index(t)
			for _, message := range going[1:] {
				remove(message)
			}
			chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)

			// The engine is asked for whole words and for parts, then for more.
			var asked atomic.Int64
			meanwhile := func() {
				if asked.Add(1) == 3 {
					remove(going[0])
				}
			}
			engine.meanwhile.Store(&meanwhile)
			list := search(nil, 1)
			if len(list.Items) != 0 || !list.PartsOfWords || list.NextCursor == nil {
				t.Fatalf("the page behind the deleted hit has %d messages, from the engine %t, and goes on %t", len(list.Items), list.PartsOfWords, list.NextCursor != nil)
			}
			engine.is(engineRefuses)
			if list = search(list.NextCursor, 50); len(list.Items) != 3 || list.PartsOfWords {
				t.Errorf("behind the deleted hit PostgreSQL lists %d messages, want 3", len(list.Items))
			}
		})
	}
}

// A list that PostgreSQL goes on with ends after as many hits as every other one, and says on each page that there are
// more.
func TestAListEndsWhereverTheEngineStopped(t *testing.T) {
	t.Parallel()
	engine := newFailingEngine(t)
	d := apptest.NewDomainWithSearchEngine(t, testenv.SearchEngineAt(t, engine.URL))
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	const most = chat.MaxRankedSearchResults
	wrote(t, d, ada, acme, general.Id, "red dashboard", 1001, 1000+most+150)
	d.Index(t)
	for _, query := range []string{"dash", "red dash"} {
		for _, pages := range []int{1, 3, 4} {
			got, truncated := handedOver(t, d, engine, ada, acme, query, 100, pages)
			slices.SortFunc(got, func(a, b openapi.Message) int { return strings.Compare(a.Id.String(), b.Id.String()) })
			different := len(slices.CompactFunc(got, func(a, b openapi.Message) bool { return a.Id == b.Id }))
			if len(got) != most || different != most || slices.Contains(truncated, false) {
				t.Errorf("%s, %d pages by the engine: %d hits, %d different, more than are listed: %v", query, pages, len(got), different, truncated)
			}
		}
	}
}
