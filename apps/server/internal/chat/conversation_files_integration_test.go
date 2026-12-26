//go:build integration

package chat_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
)

// The list of all files of a conversation (docs/specification.md 3.33). The routes have their tests in internal/api.

// putFile puts a file on a message as an upload leaves it there, in the state status.
func putFile(t *testing.T, d *apptest.Domain, space openapi.Space, message openapi.Message, position int, name, mediaType, status string) uuid.UUID {
	t.Helper()
	id := uuid.Must(uuid.NewV7())
	d.SQL(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, media_type, object_key, status, message_id, position)
		values ($1, $2::uuid, $3, $4, $5, 5, $6, $2::uuid::text, $7, $8, $9)`,
		space.Id, id, message.ConversationId, message.Author.Id, name, mediaType, status, message.Id, position)
	return id
}

func filesOf(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, params openapi.ListConversationFilesParams) openapi.ConversationFileList {
	t.Helper()
	list, err := d.Chat.ListConversationFiles(t.Context(), who.Principal(), space.Id, conversation, params)
	if err != nil {
		t.Fatalf("%s reads the files: %v", who.Name, err)
	}
	return list
}

func namesOf(list openapi.ConversationFileList) []string {
	names := []string{}
	for _, item := range list.Items {
		names = append(names, item.File.Name)
	}
	return names
}

func TestTheFilesOfAConversationAreThoseEverybodyThereCanFetch(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob)
	general, side := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "side")

	first := d.Say(t, ada, acme, general.Id, "the oldest")
	putFile(t, d, acme, first, 2, "second.pdf", "application/pdf", "released")
	putFile(t, d, acme, first, 1, "first.png", "image/png", "released")
	reply, _, err := d.Chat.CreateReply(t.Context(), bob.Principal(), acme.Id, general.Id, first.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "a reply"})
	if err != nil {
		t.Fatal(err)
	}
	putFile(t, d, acme, reply, 1, "reply.txt", "text/plain", "released")
	latest := d.Say(t, bob, acme, general.Id, "the latest")
	putFile(t, d, acme, latest, 1, "scanning.zip", "application/zip", "scanning")
	putFile(t, d, acme, latest, 2, "blocked.exe", "application/octet-stream", "blocked")
	putFile(t, d, acme, latest, 3, "uploading.txt", "text/plain", "uploading")
	taken := putFile(t, d, acme, latest, 4, "taken-back.txt", "text/plain", "released")
	d.SQL(t, "update files set deleted_at = now() where id = $1", taken)
	putFile(t, d, acme, latest, 5, "Übersicht.gif", "image/gif", "released")
	gone := d.Say(t, ada, acme, general.Id, "gone")
	putFile(t, d, acme, gone, 1, "gone.txt", "text/plain", "released")
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, gone.Id); err != nil {
		t.Fatal(err)
	}
	putFile(t, d, acme, d.Say(t, ada, acme, side.Id, "elsewhere"), 1, "elsewhere.txt", "text/plain", "released")
	d.SQL(t, `insert into files (space_id, id, conversation_id, uploader_id, name, size, object_key, status)
		values ($1, gen_random_uuid(), $2, $3, 'not sent.txt', 5, 'not sent', 'released')`, acme.Id, general.Id, bobMember.Id)

	// The newest message first, a reply where it was sent, and the files of one message in their order.
	all := filesOf(t, d, bob, acme, general.Id, openapi.ListConversationFilesParams{})
	want := []string{"Übersicht.gif", "reply.txt", "first.png", "second.pdf"}
	if got := namesOf(all); !slices.Equal(got, want) || all.NextCursor != nil {
		t.Fatalf("files %v with the cursor %v, want %v", got, all.NextCursor, want)
	}
	onReply := all.Items[1]
	if onReply.MessageId != reply.Id || onReply.ThreadRootId == nil || *onReply.ThreadRootId != first.Id || onReply.Author.Id != bobMember.Id ||
		onReply.Author.Name != "Bob" || !onReply.SentAt.Equal(reply.CreatedAt) || onReply.File.Url == nil || onReply.File.Status != openapi.Released {
		t.Errorf("the file on the reply: %+v", onReply)
	}
	if onMessage := all.Items[2]; onMessage.MessageId != first.Id || onMessage.ThreadRootId != nil || onMessage.Author.Name != "Ada" {
		t.Errorf("the file on the message: %+v", onMessage)
	}

	// Page by page, the same list: a page ends between the files of one message as well.
	one := 1
	var paged []string
	params := openapi.ListConversationFilesParams{Limit: &one}
	for range want {
		page := filesOf(t, d, ada, acme, general.Id, params)
		paged = append(paged, namesOf(page)...)
		if params.Cursor = page.NextCursor; params.Cursor == nil {
			break
		}
	}
	if !slices.Equal(paged, want) || params.Cursor != nil {
		t.Errorf("page by page %v with the cursor %v, want %v", paged, params.Cursor, want)
	}

	image, other := openapi.FileKindImage, openapi.FileKindOther
	for name, narrowed := range map[string]struct {
		params openapi.ListConversationFilesParams
		want   []string
	}{
		"images":                   {openapi.ListConversationFilesParams{Kind: &image}, []string{"Übersicht.gif", "first.png"}},
		"other files":              {openapi.ListConversationFilesParams{Kind: &other}, []string{"reply.txt", "second.pdf"}},
		"a part of the name":       {openapi.ListConversationFilesParams{Query: new("IRS")}, []string{"first.png"}},
		"space around it":          {openapi.ListConversationFilesParams{Query: new("  second ")}, []string{"second.pdf"}},
		"a letter with an accent":  {openapi.ListConversationFilesParams{Query: new("übers")}, []string{"Übersicht.gif"}},
		"the accent by itself":     {openapi.ListConversationFilesParams{Query: new("u\u0308bers")}, []string{"Übersicht.gif"}},
		"no pattern":               {openapi.ListConversationFilesParams{Query: new("%.p")}, []string{}},
		"a kind and a name":        {openapi.ListConversationFilesParams{Kind: &image, Query: new("s")}, []string{"Übersicht.gif", "first.png"}},
		"what everybody can fetch": {openapi.ListConversationFilesParams{Query: new("blocked")}, []string{}},
	} {
		if got := namesOf(filesOf(t, d, ada, acme, general.Id, narrowed.params)); !slices.Equal(got, narrowed.want) {
			t.Errorf("%s: %v, want %v", name, got, narrowed.want)
		}
	}
	// macOS puts an accented letter in a name together from two characters; whoever types one finds it all the same.
	putFile(t, d, acme, first, 3, "Gru\u0308n.txt", "text/plain", "released")
	if got := namesOf(filesOf(t, d, ada, acme, general.Id, openapi.ListConversationFilesParams{Query: new("grün")})); len(got) != 1 {
		t.Errorf("a name from macOS: %v", got)
	}

	unknown := openapi.FileKind("video")
	for name, refused := range map[string]struct {
		params openapi.ListConversationFilesParams
		field  string
	}{
		"an unknown kind":              {openapi.ListConversationFilesParams{Kind: &unknown}, "kind: invalid"},
		"a zero byte":                  {openapi.ListConversationFilesParams{Query: new("a\x00")}, "query: invalid"},
		"a name longer than any other": {openapi.ListConversationFilesParams{Query: new(strings.Repeat("a", 256))}, "query: invalid"},
		"a cursor nobody handed out":   {openapi.ListConversationFilesParams{Cursor: new("nonsense")}, "cursor: invalid"},
	} {
		if _, err := d.Chat.ListConversationFiles(t.Context(), ada.Principal(), acme.Id, general.Id, refused.params); !apptest.Refused(err, apierror.CodeInvalidRequest, refused.field) {
			t.Errorf("%s: %v, want %s", name, err, refused.field)
		}
	}

	// Whoever does not read the history does not see its files; an archived channel keeps them.
	if _, err := d.Chat.ListConversationFiles(t.Context(), bob.Principal(), acme.Id, side.Id, openapi.ListConversationFilesParams{}); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("the files of a public channel one has not joined: %v", err)
	}
	archive(t, d, ada, acme, side.Id)
	if got := namesOf(filesOf(t, d, ada, acme, side.Id, openapi.ListConversationFilesParams{})); !slices.Equal(got, []string{"elsewhere.txt"}) {
		t.Errorf("the files of an archived channel: %v", got)
	}
}
