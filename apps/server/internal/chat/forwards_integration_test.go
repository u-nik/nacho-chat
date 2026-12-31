//go:build integration

package chat_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a message carries of another one it forwards (docs/specification.md 3.32), and what is left of it once that is
// gone. The routes have their tests in internal/api.

// forward sends a copy of a message into a conversation as who.
func forward(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, message uuid.UUID, comment string) openapi.Message {
	t.Helper()
	sent, _, err := d.Chat.CreateMessage(t.Context(), who.Principal(), space.Id, conversation, openapi.ConversationMessageCreate{
		ClientId: uuid.New(), Body: comment, Forward: &openapi.ForwardCreate{MessageId: message},
	})
	if err != nil {
		t.Fatalf("%s forwards: %v", who.Name, err)
	}
	if sent.Forwarded == nil {
		t.Fatalf("%s sends %+v, which forwards nothing", who.Name, sent)
	}
	return sent
}

// attach gives a message a file that has been checked, with content in the object store.
func attach(t *testing.T, d *apptest.Domain, space openapi.Space, message openapi.Message, name, mediaType string) (file uuid.UUID, key string) {
	t.Helper()
	file = uuid.Must(uuid.NewV7())
	key = "spaces/" + space.Id.String() + "/" + file.String()
	if err := d.Deps.Store.Put(t.Context(), key, mediaType, []byte(name)); err != nil {
		t.Fatal(err)
	}
	d.SQL(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, message_id, position)
		select $1, $2, $3, $4, $5, $6, $7, $8, 'released', $9, coalesce(max(position), 0) + 1 from files where message_id = $9`,
		space.Id, file, message.ConversationId, message.Author.Id, name, len(name), mediaType, key, message.Id)
	// The application attaches files before it writes the entry in the search index, which says that there are some.
	d.SQL(t, "update message_search set search = search where space_id = $1 and message_id = $2", space.Id, message.Id)
	return file, key
}

// shown is a message as who reads it now.
func shown(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message) openapi.Message {
	t.Helper()
	got, err := d.Chat.GetMessage(t.Context(), who.Principal(), space.Id, message.ConversationId, message.Id)
	if err != nil {
		t.Fatalf("%s reads a message: %v", who.Name, err)
	}
	return got
}

// hits are the messages of a conversation a search of who finds, the newest first, each as its ID with the words marked in
// its text. The other order finds the same. The service asks for the candidates of the index of the words first and goes on
// behind them without (docs/specification.md 5.11): the query for that has to find the same on its own.
func hits(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, query string, filter chat.SearchFilter) []string {
	t.Helper()
	filter.ConversationID = &conversation
	inOrder := func(sort openapi.SearchSort) []string {
		t.Helper()
		list, err := d.Chat.SearchMessages(t.Context(), who.Principal(), space.Id, query, filter, &sort, nil, nil)
		if err != nil {
			t.Fatalf("search for %q: %v", query, err)
		}
		found := []string{}
		for _, hit := range list.Items {
			found = append(found, strings.Join(append([]string{hit.Message.Id.String()}, hit.Matches...), " "))
		}
		return found
	}
	newest := inOrder(openapi.Newest)
	if ranked := inOrder(openapi.Relevance); !slices.Equal(slices.Sorted(slices.Values(ranked)), slices.Sorted(slices.Values(newest))) {
		t.Errorf("the search for %q finds %q by time, and %q by relevance", query, newest, ranked)
	}
	alone := []string{}
	err := d.Tenants.InSpace(t.Context(), who.Principal(), space.Id, tenant.Live, func(scope *tenant.Scope) error {
		words, err := scope.Queries.ReadSearch(t.Context(), dbgen.ReadSearchParams{SearchLanguage: scope.Space.SearchLanguage, Texts: []string{query}})
		if err != nil {
			return err
		}
		ids, err := scope.Queries.SearchMessages(t.Context(), dbgen.SearchMessagesParams{
			SearchLanguage: scope.Space.SearchLanguage, Words: words[0], MemberID: scope.Member.ID, SpaceID: space.Id, BeforeID: uuid.Max,
			ConversationID: &conversation, HasFile: filter.HasFile, HasLink: filter.HasLink, InThreads: filter.InThreads, MaxRows: 50,
		})
		for _, id := range ids {
			alone = append(alone, id.String())
		}
		return err
	})
	if err != nil {
		t.Fatalf("search for %q without candidates: %v", query, err)
	}
	if !slices.EqualFunc(newest, alone, strings.HasPrefix) {
		t.Errorf("the search for %q finds %q, and %q without candidates", query, newest, alone)
	}
	return newest
}

func fileNames(files []openapi.File) []string {
	names := []string{}
	for _, file := range files {
		names = append(names, file.Name)
	}
	return names
}

// From the moment the original goes with its channel, nobody finds or reads anything of the copy, although the job that
// clears it has not come by: neither its text, nor the names of its files, in the search or among the files of the
// conversation, nor where its links lead. The comment and what belongs to it stay.
func TestNothingIsShownOfACopyWhoseOriginalIsGone(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	doomed := d.Channel(t, ada, acme, "doomed")
	original := d.Say(t, ada, acme, doomed.Id, "the harvest is in, see https://example.com/barn")
	attach(t, d, acme, original, "cellar.txt", "text/plain")
	sent := forward(t, d, ada, acme, general.Id, original.Id, "remember https://example.com/market")
	d.SQL(t, `update link_previews set state = 'ready', title = url, image_key = 'previews/' || position || '-preview.png', image_width = 1, image_height = 1
		where message_id = $1`, sent.Id)

	// The job that copies the file has come by.
	d.SQL(t, "update files set status = 'released' where message_id = $1", sent.Id)

	finds := func(when, query string, withFile bool, want ...string) {
		t.Helper()
		if got := hits(t, d, ada, acme, general.Id, query, chat.SearchFilter{HasFile: withFile}); !slices.Equal(got, want) {
			t.Errorf("%s the search for %q (with a file: %v) finds %q, want %q", when, query, withFile, got, want)
		}
	}
	id := sent.Id.String()
	leads := func() []string {
		t.Helper()
		urls := []string{}
		for _, preview := range *shown(t, d, ada, acme, sent).Previews {
			urls = append(urls, preview.Url)
		}
		return urls
	}
	image := func(position int) error {
		_, _, err := d.Chat.LinkPreviewImage(t.Context(), ada.Principal(), acme.Id, general.Id, sent.Id, position)
		return err
	}
	const before, after = "while the original is there,", "without the original"
	finds(before, "harvest", false, id+" harvest")
	finds(before, "cellar", false, id)
	finds(before, "remember", true, id+" remember")
	finds(before, "remember or harvest", false, id+" remember harvest")
	if got := leads(); len(got) != 2 || image(0) != nil || image(1) != nil {
		t.Errorf("while the original is there, the message previews %q, with the pictures %v and %v", got, image(0), image(1))
	}

	if got := namesOf(filesOf(t, d, ada, acme, general.Id, openapi.ListConversationFilesParams{})); !slices.Equal(got, []string{"cellar.txt"}) {
		t.Errorf("while the original is there, the conversation lists the files %q, want the copy", got)
	}

	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from message_forwards where cleared_at is null and body <> ''"); n != 1 {
		t.Fatalf("%d copies wait for the job, want 1: the test shows nothing otherwise", n)
	}
	for _, query := range []string{"harvest", "cellar", "barn"} {
		finds(after, query, false)
	}
	finds(after, "remember", false, id+" remember")
	finds(after, "remember", true)
	finds(after, "remember or harvest", false, id+" remember")
	if got := leads(); !slices.Equal(got, []string{"https://example.com/market"}) {
		t.Errorf("the message previews %q, want only the link of the comment", got)
	}
	if got := namesOf(filesOf(t, d, ada, acme, general.Id, openapi.ListConversationFilesParams{})); len(got) != 0 {
		t.Errorf("without the original, the conversation lists the files %q, want none", got)
	}
	if err := image(1); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("the picture of a link of the original: %v", err)
	}
	if err := image(0); err != nil {
		t.Errorf("the picture of a link of the comment: %v", err)
	}
	// An edit writes the index anew, with what the copy still holds.
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, general.Id, sent.Id, openapi.MessageUpdate{Body: "remember the market"}); err != nil {
		t.Fatal(err)
	}
	finds("after an edit of the comment", "harvest", false)
}

// The index of a space is written anew while somebody deletes an original or takes a file off a message. The job waits for
// them and writes what they leave behind: what is gone does not come back into the search (docs/specification.md 3.32, 5.11).
func TestTheIndexIsWrittenAnewWithoutWhatGoesMeanwhile(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	barn := d.Channel(t, ada, acme, "barn")
	original := d.Say(t, ada, acme, barn.Id, "the harvest is in, see https://example.com/barn")
	attach(t, d, acme, original, "cellar.txt", "text/plain")
	copied := forward(t, d, ada, acme, general.Id, original.Id, "remember")
	filed := d.Say(t, ada, acme, general.Id, "two lists")
	budget, _ := attach(t, d, acme, filed, "budget.txt", "text/plain")
	attach(t, d, acme, filed, "guests.txt", "text/plain")

	rewrite := func() error {
		return chat.NewSearchIndexWorker(d.Chat).Work(t.Context(), &river.Job[chat.SearchIndexArgs]{
			JobRow: &rivertype.JobRow{}, Args: chat.SearchIndexArgs{SpaceID: acme.Id},
		})
	}
	finds := func(when string, message openapi.Message, words ...string) {
		t.Helper()
		for _, word := range words {
			if got := hits(t, d, ada, acme, general.Id, word, chat.SearchFilter{}); len(got) != 1 || !strings.HasPrefix(got[0], message.Id.String()) {
				t.Errorf("%s the search for %q finds %q, want only %s", when, word, got, message.Id)
			}
		}
	}
	if err := rewrite(); err != nil {
		t.Fatal(err)
	}
	finds("at first", copied, "harvest", "cellar", "remember")
	if got := hits(t, d, ada, acme, general.Id, "remember", chat.SearchFilter{HasLink: true}); len(got) != 1 {
		t.Errorf("at first the search for messages with a link finds %q, want the copy", got)
	}
	finds("at first", filed, "budget", "guests", "lists")

	waiting := func(what string, n int) {
		t.Helper()
		apptest.Eventually(t, what, func() bool {
			return d.Count(t, `select count(distinct l.pid) from pg_locks l join pg_stat_activity s on s.pid = l.pid
			                   where not l.granted and s.datname = current_database()`) == n
		})
	}
	holder := d.Database.Owner(t)
	// meanwhile has the job come to a message that change is about to change.
	meanwhile := func(message openapi.Message, change func() error) {
		t.Helper()
		held, err := holder.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = held.Rollback(context.Background()) }()
		if _, err := held.Exec(t.Context(), "select 1 from messages where id = $1 for no key update", message.Id); err != nil {
			t.Fatal(err)
		}
		changed, rewritten := make(chan error, 1), make(chan error, 1)
		go func() { changed <- change() }()
		waiting("the change to wait for the message", 1)
		go func() { rewritten <- rewrite() }()
		waiting("the job to wait behind it", 2)
		if err := held.Rollback(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := errors.Join(<-changed, <-rewritten); err != nil {
			t.Fatal(err)
		}
	}
	gone := func(words ...string) {
		t.Helper()
		for _, word := range words {
			if n := d.Count(t, "select count(*) from message_search where search @@ to_tsquery('simple', $1)", word+":*"); n != 0 {
				t.Errorf("the index has %q in %d messages, want none", word, n)
			}
		}
	}
	meanwhile(copied, func() error {
		return d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, barn.Id, original.Id)
	})
	gone("harvest", "cellar")
	finds("without the original", copied, "remember")
	if n := d.Count(t, "select count(*) from message_search where has_link"); n != 0 {
		t.Errorf("the index has a link in %d messages, want none", n)
	}
	meanwhile(filed, func() error { return d.Chat.DeleteFile(t.Context(), ada.Principal(), acme.Id, budget) })
	gone("budget")
	finds("without one of its files", filed, "guests", "lists")
}

// What a message brought from another space (docs/specification.md 3.27) and somebody passed on goes with it, also while
// the message itself stays: at once for who reads, and for good with the hourly job if no other did it. Whoever passed on
// the comment of such a message passed on what it says itself: that stays with it.
func TestWhatWasPassedOnGoesWithTheCopyItCameFrom(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	shared := d.Channel(t, ada, acme, "shared")
	// brought is a message as the sync of a shared channel stores it, with its comment and what it forwards.
	brought := func(comment, text string) openapi.Message {
		t.Helper()
		message := d.Say(t, ada, acme, shared.Id, "a comment")
		d.SQL(t, "update messages set body = $2 where id = $1", message.Id, comment)
		d.SQL(t, `insert into message_forwards (space_id, message_id, author_name, kind, body, said_at) values ($1, $2, 'Mia', 'text', $3, now())`,
			acme.Id, message.Id, text)
		return message
	}
	bare, commented := brought("", "the harvest is in"), brought("a word of our own", "the barn is full")
	onward := forward(t, d, ada, acme, general.Id, bare.Id, "remember")
	comment := forward(t, d, ada, acme, general.Id, commented.Id, "")
	finds := func(query string, want ...string) {
		t.Helper()
		if got := hits(t, d, ada, acme, general.Id, query, chat.SearchFilter{}); !slices.Equal(got, want) {
			t.Errorf("the search for %q finds %q, want %q", query, got, want)
		}
	}
	if got := shown(t, d, ada, acme, onward).Forwarded; got.OriginalDeleted || got.Body != "the harvest is in" || got.AuthorName != "Mia" {
		t.Errorf("at first the block is %+v", got)
	}
	finds("remember or harvest", onward.Id.String()+" remember harvest")

	d.SQL(t, "update message_forwards set body = '', cleared_at = now() where message_id = any ($1)", []uuid.UUID{bare.Id, commented.Id})
	if got := shown(t, d, ada, acme, onward).Forwarded; !got.OriginalDeleted || got.Body != "" {
		t.Errorf("once the copy it came from is empty, the block is %+v", got)
	}
	finds("harvest")
	finds("remember or harvest", onward.Id.String()+" remember")
	if _, _, err := d.Chat.CreateMessage(t.Context(), ada.Principal(), acme.Id, shared.Id, openapi.ConversationMessageCreate{
		ClientId: uuid.New(), Forward: &openapi.ForwardCreate{MessageId: bare.Id},
	}); !apptest.Refused(err, apierror.CodeInvalidRequest, "forward: invalid") {
		t.Errorf("what is gone is forwarded once more: %v", err)
	}
	for range 2 {
		if err := chat.NewForwardsSweepWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsSweepArgs]{JobRow: &rivertype.JobRow{}}); err != nil {
			t.Fatal(err)
		}
	}
	if n := d.Count(t, "select count(*) from message_forwards where message_id = $1 and cleared_at is not null and body = ''", onward.Id); n != 1 {
		t.Error("the hourly job leaves the text of the block")
	}
	if got := shown(t, d, ada, acme, comment).Forwarded; got.OriginalDeleted || got.Body != "a word of our own" {
		t.Errorf("the block with the comment is %+v", got)
	}
	finds("word", comment.Id.String()+" word")
}

// A workflow quotes what a message says on one line (docs/specification.md 3.25, 3.32): the comment or, without one, what
// it forwards, as long as the original is there.
func TestAWorkflowQuotesWhatAMessageForwards(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	doomed := d.Channel(t, ada, acme, "doomed")
	original := d.Say(t, ada, acme, doomed.Id, "the printer is on fire")
	bare := forward(t, d, ada, acme, general.Id, original.Id, "")
	commented := forward(t, d, ada, acme, general.Id, original.Id, "again")
	quotes := func(message openapi.Message, want string) {
		t.Helper()
		got, err := d.Chat.Quote(t.Context(), ada.Principal(), acme.Id, general.Id, message.Id)
		if err != nil || got != want {
			t.Errorf("quoted is %q, %v, want %q", got, err, want)
		}
	}
	quotes(bare, "the printer is on fire")
	quotes(commented, "again")
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	quotes(bare, "")
	quotes(commented, "again")
}

// Somebody saves a message without a comment (docs/specification.md 3.31): the reminder says what it forwards, with the
// names of who and what that refers to, until the original is gone. The entry stays with the message.
func TestAReminderSaysWhatAMessageForwards(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	barn := d.Channel(t, ada, acme, "barn")
	original := d.Say(t, ada, acme, barn.Id, "all of <#"+general.Id.String()+"> to the harvest")
	sent := forward(t, d, ada, acme, general.Id, original.Id, "")
	save(t, d, ada, acme, sent.Id, time.Now().Add(time.Hour))
	passes(t, d, acme, sent.Author.Id, sent.Id)
	says := func(want string) {
		t.Helper()
		note, err := d.Chat.GetReminderNotification(t.Context(), ada.Principal(), acme.Id, sent.Id, "en")
		if err != nil || note.Kind != openapi.NotificationKindReminder || note.Body != want {
			t.Errorf("the reminder says %q (%s), %v, want %q", note.Body, note.Kind, err, want)
		}
	}
	says("Forwarded from Ada: all of #general to the harvest")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, barn.Id, original.Id); err != nil {
		t.Fatal(err)
	}
	says("Forwarded from Ada")
	if got := savedBy(t, d, ada, acme, nil); !slices.Equal(got, []uuid.UUID{sent.Id}) {
		t.Errorf("without the original ada has saved %v, want the message that forwarded it", got)
	}
}

// What was said in an archived channel is forwarded like everything else a person can read; nobody writes there any more.
func TestAMessageOfAnArchivedChannelIsForwarded(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	old := d.Channel(t, ada, acme, "old")
	original := d.Say(t, ada, acme, old.Id, "what we decided")
	d.SQL(t, "update conversations set archived_at = now() where id = $1", old.Id)
	got := forward(t, d, ada, acme, d.MainChannel(t, ada, acme).Id, original.Id, "").Forwarded
	if got.Body != "what we decided" || got.Origin == nil || got.Origin.ConversationId != old.Id {
		t.Errorf("forwarded is %+v", got)
	}
}

// failingStore answers a copy of some objects with an error, and calls before first.
type failingStore struct {
	chat.Store
	keys   []string
	before func()
}

func (s *failingStore) Copy(ctx context.Context, from, to string) error {
	if slices.Contains(s.keys, from) {
		if s.before != nil {
			s.before()
		}
		return errors.New("no route to the object store")
	}
	return s.Store.Copy(ctx, from, to)
}

// copyFiles works the job that copies the files of a forwarded message once, as the given attempt of ten, over a store.
func copyFiles(ctx context.Context, t *testing.T, d *apptest.Domain, store chat.Store, space openapi.Space, message openapi.Message, attempt int) error {
	t.Helper()
	return chat.NewForwardFilesWorker(chat.NewService(d.Tenants, d.Jobs, d.Deps.Public, store)).Work(ctx, &river.Job[chat.ForwardFilesArgs]{
		JobRow: &rivertype.JobRow{Attempt: attempt, MaxAttempts: 10}, Args: chat.ForwardFilesArgs{SpaceID: space.Id, MessageID: message.Id},
	})
}

// The last attempt to copy files says what became of them. A pod that is being stopped did not end it, and a thumbnail is
// not worth a file: worker makes another.
func TestTheLastAttemptToCopyForwardedFiles(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	original := d.Say(t, ada, acme, general.Id, "two files")
	_, far := attach(t, d, acme, original, "far.txt", "text/plain")
	picture, _ := attach(t, d, acme, original, "picture.png", "image/png")
	d.SQL(t, "update files set width = 9, height = 9, thumbnail_key = 'thumbnail', thumbnail_width = 3, thumbnail_height = 3, thumbnail_size = 7 where id = $1", picture)
	sent := forward(t, d, ada, acme, general.Id, original.Id, "")
	store := &failingStore{Store: d.Deps.Store, keys: []string{far, "thumbnail"}}

	stopping, stop := context.WithCancel(t.Context())
	defer stop()
	store.before = stop
	if err := copyFiles(stopping, t, d, store, acme, sent, 10); err == nil {
		t.Error("a stopped attempt ends without an error, so the queue would not repeat it")
	}
	got := shown(t, d, ada, acme, sent).Forwarded
	if len(got.Withheld) != 0 || !slices.Equal(fileNames(got.Attachments), []string{"far.txt", "picture.png"}) {
		t.Errorf("after an attempt that was stopped the block has %+v and names %+v", got.Attachments, got.Withheld)
	}

	// Another attempt will follow: what is there is shown.
	store.before = nil
	if err := copyFiles(t.Context(), t, d, store, acme, sent, 9); err == nil {
		t.Error("an attempt that misses a file ends without an error")
	}
	got = shown(t, d, ada, acme, sent).Forwarded
	if len(got.Withheld) != 0 || len(got.Attachments) != 2 || got.Attachments[0].Status != openapi.Uploading || got.Attachments[1].Status != openapi.Released {
		t.Errorf("before the last attempt the block has %+v and names %+v", got.Attachments, got.Withheld)
	}
	if err := copyFiles(t.Context(), t, d, store, acme, sent, 10); err == nil {
		t.Error("the last attempt fails without an error")
	}
	got = shown(t, d, ada, acme, sent).Forwarded
	if !slices.Equal(got.Withheld, []openapi.WithheldFile{{Name: "far.txt", Reason: openapi.WithheldLost}}) ||
		len(got.Attachments) != 1 || got.Attachments[0].Name != "picture.png" || got.Attachments[0].Status != openapi.Released {
		t.Fatalf("after the last attempt the block has %+v and names %+v", got.Attachments, got.Withheld)
	}
	if n := d.Count(t, "select count(*) from river.river_job where kind = 'file_thumbnail' and args->>'fileId' = $1", got.Attachments[0].Id.String()); n != 1 {
		t.Errorf("%d jobs make a thumbnail of the picture, want 1", n)
	}
}

// If the queue gave the copying up without a word to the message, the hourly job queues it again, once. Until the content
// is there, whoever forwarded cannot declare the file complete.
func TestForwardedFilesNobodyCopiesAreQueuedAgain(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	original := d.Say(t, ada, acme, general.Id, "a file")
	_, key := attach(t, d, acme, original, "a.txt", "text/plain")
	sent := forward(t, d, ada, acme, general.Id, original.Id, "")
	const jobs = "select count(*) from river.river_job where kind = 'forward_files'"
	sweep := func() {
		t.Helper()
		if err := chat.NewForwardsSweepWorker(d.Chat).Work(t.Context(), &river.Job[chat.ForwardsSweepArgs]{JobRow: &rivertype.JobRow{}}); err != nil {
			t.Fatal(err)
		}
	}
	d.SQL(t, "delete from river.river_job where kind = 'forward_files'")
	sweep()
	if n := d.Count(t, jobs); n != 0 {
		t.Errorf("%d jobs for a file that was only just forwarded, want none", n)
	}
	d.SQL(t, "update files set created_at = now() - interval '7 hours' where message_id = $1", sent.Id)
	sweep()
	sweep()
	if n := d.Count(t, jobs+" and queue = 'forwards' and max_attempts = 10"); n != 1 || d.Count(t, jobs) != 1 {
		t.Errorf("%d jobs copy the files, want 1", n)
	}

	file := sent.Forwarded.Attachments[0]
	d.SQL(t, "update files set created_at = now() where message_id = $1", sent.Id)
	var target string
	if err := d.Owner(t).QueryRow(t.Context(), "select object_key from files where id = $1", file.Id).Scan(&target); err != nil {
		t.Fatal(err)
	}
	if err := d.Deps.Store.Copy(t.Context(), key, target); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Chat.CompleteFile(t.Context(), ada.Principal(), acme.Id, file.Id); err == nil {
		t.Error("whoever forwarded a file declares it uploaded")
	}
	if got := shown(t, d, ada, acme, sent).Forwarded.Attachments[0]; got.Status != openapi.Uploading {
		t.Errorf("the file is %s before its job has run", got.Status)
	}
	if err := copyFiles(t.Context(), t, d, d.Deps.Store, acme, sent, 1); err != nil {
		t.Fatal(err)
	}
	if got := shown(t, d, ada, acme, sent).Forwarded.Attachments[0]; got.Status != openapi.Released {
		t.Errorf("the file is %s after its job", got.Status)
	}
}
