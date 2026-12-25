//go:build integration

package chat_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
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

func fileNames(files []openapi.File) []string {
	names := []string{}
	for _, file := range files {
		names = append(names, file.Name)
	}
	return names
}

// From the moment the original goes with its channel, nobody finds or reads anything of the copy, although the job that
// clears it has not come by: neither its text, nor the names of its files, nor where its links lead. The comment and
// what belongs to it stay.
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

	found := func(query string, filter chat.SearchFilter) []uuid.UUID {
		t.Helper()
		filter.ConversationID = &general.Id
		list, err := d.Chat.SearchMessages(t.Context(), ada.Principal(), acme.Id, query, filter, nil, nil)
		if err != nil {
			t.Fatalf("search for %q: %v", query, err)
		}
		ids := []uuid.UUID{}
		for _, hit := range list.Items {
			ids = append(ids, hit.Message.Id)
			if hit.Message.Forwarded.OriginalDeleted && !slices.Equal(hit.Matches, []string{query}) {
				t.Errorf("the search for %q marks %q", query, hit.Matches)
			}
		}
		return ids
	}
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
	withFile := chat.SearchFilter{HasFile: true}
	for _, query := range []string{"harvest", "cellar", "remember"} {
		if got := found(query, chat.SearchFilter{}); !slices.Equal(got, []uuid.UUID{sent.Id}) {
			t.Errorf("while the original is there, the search for %q finds %v", query, got)
		}
	}
	if got := found("remember", withFile); len(got) != 1 {
		t.Errorf("while the original is there, the search for messages with files finds %v", got)
	}
	if got := leads(); len(got) != 2 || image(0) != nil || image(1) != nil {
		t.Errorf("while the original is there, the message previews %q, with the pictures %v and %v", got, image(0), image(1))
	}

	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	if n := d.Count(t, "select count(*) from message_forwards where cleared_at is null and body <> ''"); n != 1 {
		t.Fatalf("%d copies wait for the job, want 1: the test shows nothing otherwise", n)
	}
	for _, query := range []string{"harvest", "cellar", "barn"} {
		if got := found(query, chat.SearchFilter{}); len(got) != 0 {
			t.Errorf("the search for %q still finds %v", query, got)
		}
	}
	if got := found("remember", chat.SearchFilter{}); !slices.Equal(got, []uuid.UUID{sent.Id}) {
		t.Errorf("the search for the comment finds %v", got)
	}
	if got := found("remember", withFile); len(got) != 0 {
		t.Errorf("the search for messages with files still finds %v", got)
	}
	if got := leads(); !slices.Equal(got, []string{"https://example.com/market"}) {
		t.Errorf("the message previews %q, want only the link of the comment", got)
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
	if got := found("harvest", chat.SearchFilter{}); len(got) != 0 {
		t.Errorf("after an edit of the comment the search finds %v", got)
	}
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
