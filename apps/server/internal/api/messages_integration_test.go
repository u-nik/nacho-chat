//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func messagePath(space openapi.Space, conversation, message uuid.UUID) string {
	return conversationPath(space, conversation, "/messages/", message.String())
}

func bodies(messages []openapi.Message) []string {
	found := []string{}
	for _, message := range messages {
		found = append(found, message.Body)
	}
	return found
}

func seqs(messages []openapi.Message) []int64 {
	found := []int64{}
	for _, message := range messages {
		found = append(found, message.Seq)
	}
	return found
}

// post sends a message with a client id of the caller's choosing.
func (a *app) post(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, clientID any, text any) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/messages"), object{"clientId": clientID, "body": text})
}

func (a *app) readState(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, seq int64) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, conversationPath(space, conversation, "/read-state"), object{"lastReadSeq": seq})
}

func TestWhatIsSaidStandsInARowWithItsAuthorAndItsAddress(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)

	clientID := uuid.New()
	sent := a.post(t, ada, acme, general.Id, clientID, "hello")
	first := into[openapi.Message](t, sent, http.StatusCreated)
	if first.Seq != 1 || first.Body != "hello" || first.ClientId != clientID || first.ConversationId != general.Id {
		t.Fatalf("first message = %+v", first)
	}
	if first.Id.Version() != 7 {
		t.Errorf("the id of a message is a UUID of version %d, want 7 so that ids sort by time", first.Id.Version())
	}
	if first.Author.Id != acme.Membership.MemberId || first.Author.Name != "Ada" || first.Author.Status != openapi.MemberStatusActive {
		t.Errorf("author = %+v", first.Author)
	}
	if first.EditedAt != nil || first.DeletedAt != nil || first.CreatedAt.IsZero() {
		t.Errorf("a fresh message looks touched: %+v", first)
	}
	if want := a.origin + "/s/acme/c/" + general.Id.String() + "/m/" + first.Id.String(); first.Permalink != want {
		t.Errorf("permalink = %q, want %q", first.Permalink, want)
	}
	if want := messagePath(acme, general.Id, first.Id); sent.header.Get("Location") != want {
		t.Errorf("Location = %q, want %q", sent.header.Get("Location"), want)
	}
	if got := into[openapi.Message](t, a.call(t, bob, http.MethodGet, messagePath(acme, general.Id, first.Id), nil), http.StatusOK); !reflect.DeepEqual(got, first) {
		t.Errorf("the message read by another member = %+v, want what its author got back", got)
	}

	second := a.say(t, bob, acme, general.Id, "hi ada")
	third := a.say(t, ada, acme, general.Id, "how are you?")
	if second.Seq != 2 || third.Seq != 3 || second.Author.Id != bobMember.Id {
		t.Errorf("messages in a row = %d by %s, %d", second.Seq, second.Author.Name, third.Seq)
	}
	if got := a.conversation(t, ada, acme, general.Id).LastSeq; got != 3 {
		t.Errorf("the conversation is at %d, want 3", got)
	}
	if got := bodies(a.history(t, bob, acme, general.Id, "")); !slices.Equal(got, []string{"hello", "hi ada", "how are you?"}) {
		t.Errorf("history = %v", got)
	}

	// Somebody who is locked out or gone still stands next to what they said.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	if got := a.history(t, ada, acme, general.Id, "")[1].Author; got.Name != "Bob" || got.Status != openapi.MemberStatusDeactivated {
		t.Errorf("author who is deactivated = %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d", got.status)
	}
	if got := a.history(t, ada, acme, general.Id, "")[1]; got.Author.Name != "Bob" || got.Author.Status != openapi.MemberStatusRemoved || got.Body != "hi ada" {
		t.Errorf("message of somebody who left = %+v", got)
	}
}

func TestAMessageSentTwiceIsStoredOnce(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	other := a.channel(t, ada, acme, "other", nil)
	if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, other.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d", got.status)
	}

	clientID := uuid.New()
	first := into[openapi.Message](t, a.post(t, ada, acme, general.Id, clientID, "once"), http.StatusCreated)
	// The answer got lost and the client tries again: it gets the message there is, not a second one, even
	// if the text it sends now is another.
	for _, text := range []string{"once", "twice"} {
		again := a.post(t, ada, acme, general.Id, clientID, text)
		if got := into[openapi.Message](t, again, http.StatusOK); !reflect.DeepEqual(got, first) {
			t.Errorf("sent again with %q = %+v, want the stored message %+v", text, got, first)
		}
		if again.header.Get("Location") != "" {
			t.Errorf("an answer that created nothing carries Location %q", again.header.Get("Location"))
		}
	}
	if got := a.conversation(t, ada, acme, general.Id).LastSeq; got != 1 {
		t.Errorf("the conversation is at %d after sending the same message three times", got)
	}

	// The id is the client's own: the same one from somebody else or in another conversation is another message.
	if got := into[openapi.Message](t, a.post(t, bob, acme, general.Id, clientID, "mine"), http.StatusCreated); got.Seq != 2 || got.Id == first.Id {
		t.Errorf("the same client id from another member = %+v", got)
	}
	if got := into[openapi.Message](t, a.post(t, ada, acme, other.Id, clientID, "elsewhere"), http.StatusCreated); got.Seq != 1 || got.Id == first.Id {
		t.Errorf("the same client id in another conversation = %+v", got)
	}

	// Many tabs at once, each message sent three times: every one is stored once and the row has no gap.
	const senders = 12
	var wg sync.WaitGroup
	results := make(chan answer, senders*3)
	ids := make([]uuid.UUID, senders)
	for i := range senders {
		ids[i] = uuid.New()
		for range 3 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				who := ada
				if i%2 == 1 {
					who = bob
				}
				results <- a.call(t, who, http.MethodPost, conversationPath(acme, other.Id, "/messages"),
					object{"clientId": ids[i], "body": fmt.Sprintf("message %d", i)})
			}()
		}
	}
	wg.Wait()
	close(results)
	created, repeated := 0, 0
	stored := map[uuid.UUID]uuid.UUID{}
	for got := range results {
		switch got.status {
		case http.StatusCreated:
			created++
		case http.StatusOK:
			repeated++
		default:
			t.Fatalf("sending at once: status %d, body %q", got.status, got.body)
		}
		message := into[openapi.Message](t, got, got.status)
		if known, ok := stored[message.ClientId]; ok && known != message.Id {
			t.Errorf("client id %s led to two messages", message.ClientId)
		}
		stored[message.ClientId] = message.Id
	}
	if created != senders || repeated != senders*2 {
		t.Errorf("%d created and %d repeated, want %d and %d", created, repeated, senders, senders*2)
	}
	history := a.history(t, ada, acme, other.Id, "")
	want := []int64{}
	for seq := int64(1); seq <= senders+1; seq++ {
		want = append(want, seq)
	}
	if !slices.Equal(seqs(history), want) {
		t.Errorf("sequence after sending at once = %v, want %v", seqs(history), want)
	}
}

func TestMessagesAreCheckedAndStoredTheWayTheyAreShown(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)

	for name, tc := range map[string]struct {
		clientID, body any
		want           string
	}{
		"no text":              {uuid.New(), "", "body: required"},
		"only space":           {uuid.New(), " \n\t \r\n ", "body: required"},
		"too long":             {uuid.New(), strings.Repeat("x", 10001), "body: too_long"},
		"too long in letters":  {uuid.New(), strings.Repeat("ü", 10001), "body: too_long"},
		"a NUL":                {uuid.New(), "a\x00b", "body: invalid"},
		"an escape character":  {uuid.New(), "a\x1bb", "body: invalid"},
		"a client id of zeros": {uuid.Nil, "hello", "clientId: required"},
		"nothing at all":       {uuid.Nil, "", "body: required, clientId: required"},
	} {
		got := a.post(t, ada, acme, general.Id, tc.clientID, tc.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(got.fields(t), ", ") != tc.want {
			t.Errorf("%s: status %d, fields %v, want %s", name, got.status, got.fields(t), tc.want)
		}
	}
	for name, body := range map[string]object{
		"no client id":            {"body": "hello"},
		"a client id that is not": {"clientId": "tab-1", "body": "hello"},
		"a text that is a number": {"clientId": uuid.New(), "body": 7},
		"no body":                 {"clientId": uuid.New()},
	} {
		got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/messages"), body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.conversation(t, ada, acme, general.Id).LastSeq; got != 0 {
		t.Fatalf("refused messages took %d places in the conversation", got)
	}

	for name, tc := range map[string]struct{ sent, stored string }{
		"as long as allowed":           {strings.Repeat("x", 10000), strings.Repeat("x", 10000)},
		"as long as allowed, letters":  {strings.Repeat("ü", 10000), strings.Repeat("ü", 10000)},
		"line ends of other systems":   {"one\r\ntwo\rthree", "one\ntwo\nthree"},
		"space around":                 {"\n\n  \n  indented code\nlast line  \n\n ", "  indented code\nlast line"},
		"blank lines inside":           {"one\n\n\ntwo", "one\n\n\ntwo"},
		"tabs":                         {"a\tb", "a\tb"},
		"markup that is not ours":      {"<script>alert(1)</script> **bold**", "<script>alert(1)</script> **bold**"},
		"emoji and joined characters":  {"👩‍👩‍👧 مرحبا", "👩‍👩‍👧 مرحبا"},
		"trimmed down to the allowed":  {strings.Repeat("x", 10000) + "   \n", strings.Repeat("x", 10000)},
		"a client id in capital form":  {"same message", "same message"},
		"what looks like a sql string": {"'; drop table messages; --", "'; drop table messages; --"},
	} {
		got := into[openapi.Message](t, a.post(t, ada, acme, general.Id, uuid.New(), tc.sent), http.StatusCreated)
		if got.Body != tc.stored {
			t.Errorf("%s: stored %q, want %q", name, got.Body, tc.stored)
		}
		if read := into[openapi.Message](t, a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, got.Id), nil), http.StatusOK); read.Body != tc.stored {
			t.Errorf("%s: read back %q, want %q", name, read.Body, tc.stored)
		}
	}
}

func TestTheHistoryIsReadInPagesFromEitherEnd(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	if got := a.history(t, bob, acme, general.Id, ""); len(got) != 0 {
		t.Fatalf("history of a conversation nobody spoke in = %+v", got)
	}
	for i := 1; i <= 7; i++ {
		a.say(t, ada, acme, general.Id, fmt.Sprintf("m%d", i))
	}

	for query, want := range map[string][]int64{
		"":                  {1, 2, 3, 4, 5, 6, 7},
		"?limit=3":          {5, 6, 7},
		"?before=5&limit=3": {2, 3, 4},
		"?before=5":         {1, 2, 3, 4},
		"?before=2":         {1},
		"?before=1":         {},
		"?before=100":       {1, 2, 3, 4, 5, 6, 7},
		"?after=5":          {6, 7},
		"?after=0&limit=2":  {1, 2},
		"?after=2&limit=3":  {3, 4, 5},
		"?after=7":          {},
		"?after=100":        {},
		"?limit=100":        {1, 2, 3, 4, 5, 6, 7},
	} {
		if got := seqs(a.history(t, bob, acme, general.Id, query)); !slices.Equal(got, want) {
			t.Errorf("history%s = %v, want %v", query, got, want)
		}
	}
	for query, want := range map[string]string{
		"?before=3&after=1": "after: not_allowed",
		"?before=0":         "before: invalid",
		"?before=-4":        "before: invalid",
		"?after=-1":         "after: invalid",
		"?limit=0":          "limit: invalid",
		"?limit=101":        "limit: invalid",
	} {
		got := a.call(t, bob, http.MethodGet, conversationPath(acme, general.Id, "/messages")+query, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("history%s: status %d, fields %v, want %s", query, got.status, got.fields(t), want)
		}
	}
	for _, query := range []string{"?before=abc", "?after=1.5", "?limit=many", "?before=99999999999999999999"} {
		got := a.call(t, bob, http.MethodGet, conversationPath(acme, general.Id, "/messages")+query, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("history%s: status %d, body %q", query, got.status, got.body)
		}
	}
}

func TestOnlyItsAuthorEditsAMessage(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	other := a.channel(t, ada, acme, "other", nil)
	said := a.say(t, bob, acme, general.Id, "first draft")
	elsewhere := a.say(t, ada, acme, other.Id, "in another channel")
	edit := func(who *person, message uuid.UUID, text any) answer {
		return a.call(t, who, http.MethodPatch, messagePath(acme, general.Id, message), object{"body": text})
	}

	// Not even who owns the space rewrites what somebody else said.
	if got := edit(ada, said.Id, "what bob meant"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the owner edits a message of a member: status %d, body %q", got.status, got.body)
	}
	// Saving it unchanged is no edit.
	if got := into[openapi.Message](t, edit(bob, said.Id, "first draft\n"), http.StatusOK); got.EditedAt != nil || !reflect.DeepEqual(got, said) {
		t.Errorf("saved unchanged = %+v, want it untouched", got)
	}
	edited := into[openapi.Message](t, edit(bob, said.Id, "second\r\ndraft  "), http.StatusOK)
	if edited.Body != "second\ndraft" || edited.EditedAt == nil || edited.Seq != said.Seq || edited.Id != said.Id || !edited.CreatedAt.Equal(said.CreatedAt) {
		t.Fatalf("after editing = %+v", edited)
	}
	if got := a.history(t, ada, acme, general.Id, ""); len(got) != 1 || got[0].Body != "second\ndraft" || got[0].EditedAt == nil {
		t.Errorf("history after editing = %+v", got)
	}
	if got := a.conversation(t, ada, acme, general.Id); got.LastSeq != 1 || got.Membership.UnreadCount != 1 {
		t.Errorf("editing moved the conversation or what is unread in it: %+v", got)
	}

	for name, tc := range map[string]struct {
		text any
		want string
	}{
		"to nothing":  {"  ", "body: required"},
		"to too much": {strings.Repeat("x", 10001), "body: too_long"},
		"to a NUL":    {"\x00", "body: invalid"},
	} {
		got := edit(bob, said.Id, tc.text)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{tc.want}) {
			t.Errorf("edit %s: status %d, fields %v, want %s", name, got.status, got.fields(t), tc.want)
		}
	}
	// A message is found in its own conversation only.
	for name, message := range map[string]uuid.UUID{"no message": uuid.New(), "a message of another conversation": elsewhere.Id} {
		if got := edit(ada, message, "anything"); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("edit %s: status %d, body %q", name, got.status, got.body)
		}
		if got := a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, message), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("read %s: status %d, body %q", name, got.status, got.body)
		}
		if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("delete %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.history(t, ada, acme, other.Id, ""); len(got) != 1 || got[0].Body != "in another channel" || got[0].DeletedAt != nil {
		t.Errorf("the message of the other conversation after the attempts = %+v", got)
	}
}

func TestDeletedMessagesLeaveTheirPlaceWithoutTheirText(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "admin")
	general := a.mainChannel(t, ada, acme)
	own := a.say(t, bob, acme, general.Id, "a secret I regret")
	rude := a.say(t, bob, acme, general.Id, "something rude")
	remove := func(who *person, conversation, message uuid.UUID) answer {
		return a.call(t, who, http.MethodDelete, messagePath(acme, conversation, message), nil)
	}

	// Another member does not; the author does, and so does who manages the space.
	if got := remove(cy, general.Id, own.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member deletes what another said: status %d, body %q", got.status, got.body)
	}
	if got := remove(bob, general.Id, own.Id); got.status != http.StatusNoContent {
		t.Fatalf("the author deletes: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "message.deleted"); n != 0 {
		t.Errorf("deleting one's own message left %d entries in the audit log", n)
	}
	if got := remove(dan, general.Id, rude.Id); got.status != http.StatusNoContent {
		t.Fatalf("an admin deletes: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "message.deleted"); n != 1 {
		t.Errorf("%d entries in the audit log for the message an admin deleted, want 1", n)
	}
	// The audit log names who and where, never what was said.
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and data::text like '%rude%'", acme.Id); n != 0 {
		t.Error("the audit log holds the text of the deleted message")
	}

	// The text is gone from the database at once; the place in the row stays.
	if n := a.count(t, "select count(*) from messages where conversation_id = $1 and body <> ''", general.Id); n != 0 {
		t.Errorf("%d deleted messages still have their text", n)
	}
	history := a.history(t, cy, acme, general.Id, "")
	if !slices.Equal(seqs(history), []int64{1, 2}) {
		t.Fatalf("history = %+v", history)
	}
	for _, message := range history {
		if message.Body != "" || message.DeletedAt == nil || message.Author.Name != "Bob" {
			t.Errorf("deleted message in the history = %+v", message)
		}
	}
	for name, got := range map[string]answer{
		"read": a.call(t, bob, http.MethodGet, messagePath(acme, general.Id, own.Id), nil),
		"edit": a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, own.Id), object{"body": "back again"}),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s a deleted message: status %d, body %q", name, got.status, got.body)
		}
	}
	// Deleting what is deleted is done already, for who may delete it; it is no way to learn about it.
	if got := remove(bob, general.Id, own.Id); got.status != http.StatusNoContent {
		t.Errorf("deleting twice: status %d, body %q", got.status, got.body)
	}
	if got := remove(cy, general.Id, own.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("another member deletes a deleted message: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "message.deleted"); n != 1 {
		t.Errorf("%d entries in the audit log after deleting twice, want 1", n)
	}
	// The next message takes the next place, and the same message cannot be sent into the gap.
	if got := a.say(t, cy, acme, general.Id, "moving on"); got.Seq != 3 {
		t.Errorf("message after the deleted ones has place %d, want 3", got.Seq)
	}
	if got := into[openapi.Message](t, a.post(t, bob, acme, general.Id, own.ClientId, "a secret I regret"), http.StatusOK); got.Body != "" || got.DeletedAt == nil {
		t.Errorf("the deleted message sent again = %+v, want the deleted one", got)
	}

	// Managing the space does not open a conversation: an admin deletes where they can read.
	town := a.channel(t, bob, acme, "town", nil)
	there := a.say(t, bob, acme, town.Id, "not for dan to remove")
	if got := remove(dan, town.Id, there.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("an admin deletes in a channel they have not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, dan, http.MethodPut, conversationMemberPath(acme, town.Id, danMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d", got.status)
	}
	if got := remove(dan, town.Id, there.Id); got.status != http.StatusNoContent {
		t.Errorf("an admin deletes after joining: status %d, body %q", got.status, got.body)
	}
}

func TestTheReadStateBelongsToTheMemberAndCountsWhatIsNew(t *testing.T) {
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	town := a.channel(t, ada, acme, "town", nil)
	for i := 1; i <= 3; i++ {
		a.say(t, ada, acme, general.Id, fmt.Sprintf("m%d", i))
	}
	membership := func(who *person, conversation uuid.UUID) openapi.ConversationMembership {
		t.Helper()
		got := a.conversation(t, who, acme, conversation)
		if got.Membership == nil {
			t.Fatalf("%s is no member of %s", who.name, got.Name)
		}
		return *got.Membership
	}

	// Whoever says something has read up to there; everybody else has that much to read.
	if got := membership(ada, general.Id); got.LastReadSeq != 3 || got.UnreadCount != 0 {
		t.Errorf("the one who spoke = %+v", got)
	}
	if got := membership(bob, general.Id); got.LastReadSeq != 0 || got.UnreadCount != 3 {
		t.Errorf("the one who listened = %+v", got)
	}
	if got := into[openapi.ReadState](t, a.readState(t, bob, acme, general.Id, 2), http.StatusOK); got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("after reading two = %+v", got)
	}
	if got := membership(bob, general.Id); got.LastReadSeq != 2 || got.UnreadCount != 1 {
		t.Errorf("stored after reading two = %+v", got)
	}
	if got := membership(ada, general.Id); got.LastReadSeq != 3 {
		t.Errorf("bob reading moved the read state of ada to %d", got.LastReadSeq)
	}
	// Marking as unread is going back, down to the beginning.
	if got := into[openapi.ReadState](t, a.readState(t, bob, acme, general.Id, 0), http.StatusOK); got.LastReadSeq != 0 || got.UnreadCount != 3 {
		t.Errorf("after marking everything unread = %+v", got)
	}
	if got := into[openapi.ReadState](t, a.readState(t, bob, acme, general.Id, 3), http.StatusOK); got.UnreadCount != 0 {
		t.Errorf("after reading everything = %+v", got)
	}
	// Nobody has read what was not said yet.
	for _, seq := range []int64{4, -1} {
		got := a.readState(t, bob, acme, general.Id, seq)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"lastReadSeq: invalid"}) {
			t.Errorf("read up to %d: status %d, body %q", seq, got.status, got.body)
		}
	}
	for name, body := range map[string]object{"a text": {"lastReadSeq": "all"}, "half a message": {"lastReadSeq": 1.5}, "a list": {"lastReadSeq": []int{3}}} {
		got := a.call(t, bob, http.MethodPut, conversationPath(acme, general.Id, "/read-state"), body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("read state of %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := membership(bob, general.Id); got.LastReadSeq != 3 {
		t.Errorf("refused requests moved the read state to %d", got.LastReadSeq)
	}
	// A channel one has not joined has no read state.
	if got := a.readState(t, bob, acme, town.Id, 0); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("read state in a channel not joined: status %d, body %q", got.status, got.body)
	}
	// A deleted message was a message: it does not come back as unread, and the count does not shrink.
	said := a.say(t, ada, acme, general.Id, "m4")
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	if got := membership(bob, general.Id); got.UnreadCount != 1 {
		t.Errorf("unread after the only new message was deleted = %d, want 1: the place is still there", got.UnreadCount)
	}

	// The counts per space add up what is unread in the conversations one belongs to.
	globex := a.space(t, bob, "globex")
	a.join(t, bob, globex, cy, "member")
	a.say(t, bob, acme, general.Id, "bob speaks, so he has read")
	if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d", got.status)
	}
	unread := func(who *person) map[uuid.UUID]int64 {
		t.Helper()
		counts := into[openapi.UnreadCounts](t, a.call(t, who, http.MethodGet, "/api/v1/account/unread", nil), http.StatusOK)
		found := map[uuid.UUID]int64{}
		for _, entry := range counts.Spaces {
			if _, twice := found[entry.SpaceId]; twice {
				t.Errorf("space %s is counted twice", entry.SpaceId)
			}
			found[entry.SpaceId] = entry.UnreadCount
		}
		return found
	}
	if got := unread(ada); len(got) != 1 || got[acme.Id] != 1 {
		t.Errorf("unread of ada = %v, want the one message of bob", got)
	}
	if got := unread(bob); len(got) != 2 || got[acme.Id] != 0 || got[globex.Id] != 0 {
		t.Errorf("unread of bob = %v, want nothing in his two spaces", got)
	}
	a.say(t, ada, acme, town.Id, "t1")
	a.say(t, ada, acme, town.Id, "t2")
	a.say(t, ada, acme, general.Id, "g6")
	if got := unread(bob); len(got) != 2 || got[acme.Id] != 3 || got[globex.Id] != 0 {
		t.Errorf("unread of bob = %v, want 3 in acme, from two conversations, and 0 in globex", got)
	}
	if got := unread(ada); len(got) != 1 || got[acme.Id] != 0 {
		t.Errorf("unread of ada after she spoke = %v, want nothing", got)
	}
	if got := unread(cy); len(got) != 1 || got[globex.Id] != 0 {
		t.Errorf("unread of cy = %v, want globex alone", got)
	}
	// A space one is locked out of counts nothing, and neither does one that is deleted.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	if got := unread(bob); len(got) != 1 || got[globex.Id] != 0 {
		t.Errorf("unread of bob while deactivated in acme = %v, want globex alone", got)
	}
	if got := a.call(t, bob, http.MethodPut, spacePath(globex, "/deletion"), object{"slug": globex.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	if got := unread(bob); len(got) != 0 {
		t.Errorf("unread of bob without any space = %v", got)
	}
}

func TestBootstrapIsTheFirstPageOfEverythingTheClientStartsWith(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	globex := a.space(t, bob, "globex")
	a.channel(t, ada, acme, "ada-only", object{"private": true})
	a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, "welcome")

	plain := into[openapi.Bootstrap](t, a.call(t, bob, http.MethodGet, "/api/v1/bootstrap", nil), http.StatusOK)
	if plain.Account.Id != bob.id || plain.Conversations != nil {
		t.Fatalf("bootstrap without a space = %+v", plain)
	}
	slugs := []string{}
	for _, space := range plain.Spaces.Items {
		slugs = append(slugs, space.Slug)
	}
	slices.Sort(slugs)
	if !slices.Equal(slugs, []string{"acme", "globex"}) || len(plain.Unread.Spaces) != 2 {
		t.Errorf("bootstrap: spaces %v, unread %+v", slugs, plain.Unread.Spaces)
	}

	inSpace := into[openapi.Bootstrap](t, a.call(t, bob, http.MethodGet, "/api/v1/bootstrap?spaceId="+acme.Id.String(), nil), http.StatusOK)
	if inSpace.Conversations == nil {
		t.Fatal("bootstrap for a space lacks its conversations")
	}
	if got := channelNames(inSpace.Conversations.Items); !slices.Equal(got, []string{"general"}) {
		t.Errorf("conversations at the start = %v, want what bob belongs to", got)
	}
	if got := inSpace.Conversations.Items[0].Membership; got == nil || got.UnreadCount != 1 {
		t.Errorf("membership at the start = %+v", got)
	}
	// It is what the routes of the parts answer.
	listed := into[openapi.ConversationList](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/conversations"), nil), http.StatusOK)
	if !reflect.DeepEqual(listed.Items, inSpace.Conversations.Items) {
		t.Errorf("bootstrap shows %+v, the list of conversations %+v", inSpace.Conversations.Items, listed.Items)
	}

	// A space one does not belong to, or that does not exist, is left out: the page still starts, and the
	// answer does not say which of the two it is.
	for name, id := range map[string]uuid.UUID{"a space of others": globex.Id, "no space": uuid.New()} {
		got := into[openapi.Bootstrap](t, a.call(t, ada, http.MethodGet, "/api/v1/bootstrap?spaceId="+id.String(), nil), http.StatusOK)
		if got.Conversations != nil || got.Account.Id != ada.id || len(got.Spaces.Items) != 1 {
			t.Errorf("bootstrap for %s = %+v", name, got)
		}
	}
	if got := a.call(t, ada, http.MethodGet, "/api/v1/bootstrap?spaceId=acme", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("bootstrap with a slug instead of an id: status %d, body %q", got.status, got.body)
	}
	stranger := a.browser(t)
	if got := a.do(t, stranger, http.MethodGet, "/api/v1/bootstrap", nil); !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
		t.Errorf("bootstrap without a session: status %d, body %q", got.status, got.body)
	}
}
