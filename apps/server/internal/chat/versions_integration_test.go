//go:build integration

package chat_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// What a message said before it was edited (docs/specification.md 3.7): what is kept, for whom, and when it goes. The
// route has its tests in internal/api, as have an application that edits, the export and the deletion of an account.

func versions(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, message openapi.Message) openapi.MessageVersionList {
	t.Helper()
	list, err := d.Chat.ListMessageVersions(t.Context(), who.AccountID, space.Id, message.ConversationId, message.Id)
	if err != nil {
		t.Fatalf("%s reads what %s said: %v", who.Name, message.Id, err)
	}
	return list
}

// versionTexts are the texts of a list, the newest first.
func versionTexts(list openapi.MessageVersionList) []string {
	texts := []string{}
	for _, version := range list.Items {
		texts = append(texts, version.Body)
	}
	return texts
}

func kept(t *testing.T, d *apptest.Domain) int {
	t.Helper()
	return d.Count(t, "select count(*) from message_versions")
}

// Every text a message had is there with the time from which it applied, the newest first; the first is what it says
// now. A text brought back is an edit like any other, and an edit that changes nothing leaves nothing.
func TestAnEditKeepsWhatTheMessageSaid(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	message := d.Say(t, ada, acme, general.Id, "one")

	list := versions(t, d, ada, acme, message)
	if len(list.Items) != 1 || !list.Items[0].Current || !list.Items[0].AppliedAt.Equal(message.CreatedAt) || !list.OriginalKept {
		t.Errorf("never edited, the message said %+v", list)
	}

	since := []time.Time{message.CreatedAt}
	for _, text := range []string{"two", "three", "four"} {
		edited := edits(t, d, ada, acme, message, text)
		since = append(since, *edited.EditedAt)
	}
	list = versions(t, d, ada, acme, message)
	if got := versionTexts(list); !slices.Equal(got, []string{"four", "three", "two", "one"}) || !list.OriginalKept {
		t.Errorf("the message said %q, its first text kept: %t", got, list.OriginalKept)
	}
	for i, version := range list.Items {
		number := len(since) - i
		if version.Number != number || version.Current != (i == 0) || !version.AppliedAt.Equal(since[number-1]) || version.Via != nil {
			t.Errorf("%q is %+v, want number %d since %s", version.Body, version, number, since[number-1])
		}
	}

	edits(t, d, ada, acme, message, "four", "four  ")
	if got := kept(t, d); got != 3 {
		t.Errorf("after edits that change nothing %d texts are kept, want 3", got)
	}
	edits(t, d, ada, acme, message, "one")
	if got := versionTexts(versions(t, d, ada, acme, message)); !slices.Equal(got, []string{"one", "four", "three", "two", "one"}) {
		t.Errorf("with the first text back the message said %q", got)
	}
}

// Up to 50 earlier texts are kept. Beyond that the oldest one after the first goes: the first always stays.
func TestTheFirstTextOutlivesTheLimit(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	message := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "text 1")
	want := []string{"text 1"}
	for i := 2; i <= chat.MaxVersionsPerMessage+1; i++ {
		text := fmt.Sprintf("text %d", i)
		edits(t, d, ada, acme, message, text)
		want = slices.Insert(want, 0, text)
	}
	if got := versionTexts(versions(t, d, ada, acme, message)); !slices.Equal(got, want) {
		t.Fatalf("at the limit the message said %q", got)
	}
	for i := chat.MaxVersionsPerMessage + 2; i <= chat.MaxVersionsPerMessage+4; i++ {
		text := fmt.Sprintf("text %d", i)
		edits(t, d, ada, acme, message, text)
		want = slices.Delete(slices.Insert(want, 0, text), len(want)-1, len(want))
		list := versions(t, d, ada, acme, message)
		if got := versionTexts(list); !slices.Equal(got, want) || !list.OriginalKept {
			t.Errorf("beyond the limit the message said %q, want %q", got, want)
		}
		if got := kept(t, d); got != chat.MaxVersionsPerMessage {
			t.Errorf("%d texts are kept, want %d", got, chat.MaxVersionsPerMessage)
		}
	}
}

// Nobody but the author learns that there is a history, whatever they may do with the message otherwise. The author reads
// it as long as they read the message.
func TestOnlyTheAuthorReadsWhatTheMessageSaid(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme, zeta := d.Space(t, ada, "acme"), d.Space(t, cy, "zeta")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	town := d.Channel(t, ada, acme, "town")
	for _, member := range []openapi.Member{bobMember, cyMember} {
		if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, town.Id, member.Id); err != nil {
			t.Fatal(err)
		}
	}
	message := d.Say(t, bob, acme, town.Id, "one")
	edits(t, d, bob, acme, message, "two")

	refused := func(who *apptest.Person, space openapi.Space, conversation, id uuid.UUID, why string) {
		t.Helper()
		if list, err := d.Chat.ListMessageVersions(t.Context(), who.AccountID, space.Id, conversation, id); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s: %+v, %v, want not_found", why, list, err)
		}
	}
	refused(ada, acme, town.Id, message.Id, "the owner of the Space")
	refused(cy, acme, town.Id, message.Id, "another member of the channel")
	refused(cy, zeta, town.Id, message.Id, "in another Space")
	refused(bob, acme, d.MainChannel(t, bob, acme).Id, message.Id, "in another conversation")
	refused(bob, acme, town.Id, uuid.New(), "a message that does not exist")

	// In an archived channel nothing can be edited, but what was said is still there.
	yes, etag := true, d.Conversation(t, ada, acme, town.Id).Etag
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, town.Id, &etag, openapi.ConversationUpdate{Archived: &yes}); err != nil {
		t.Fatal(err)
	}
	if got := versionTexts(versions(t, d, bob, acme, message)); !slices.Equal(got, []string{"two", "one"}) {
		t.Errorf("in the archived channel bob said %q", got)
	}

	// Whoever is no longer in a private channel reads nothing of it any more.
	vault, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "vault", Private: &yes})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := d.Chat.AddConversationMember(t.Context(), ada.Principal(), acme.Id, vault.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	locked := edits(t, d, bob, acme, d.Say(t, bob, acme, vault.Id, "one"), "two")
	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, vault.Id, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	refused(bob, acme, vault.Id, locked.Id, "whoever left the channel")
}

// A message edited before versions were kept has none of then, and says so. From the next edit on it has a history.
func TestAnEditFromBeforeIsNotMadeUp(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	message := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "one")
	// As a pod of the previous release edits.
	d.SQL(t, "update messages set body = 'two', edited_at = clock_timestamp() where id = $1", message.Id)
	if list := versions(t, d, ada, acme, message); list.OriginalKept || !slices.Equal(versionTexts(list), []string{"two"}) {
		t.Errorf("the message said %+v", list)
	}
	edits(t, d, ada, acme, message, "three")
	if list := versions(t, d, ada, acme, message); list.OriginalKept || !slices.Equal(versionTexts(list), []string{"three", "two"}) {
		t.Errorf("after an edit the message said %+v", list)
	}
}

// What the earlier texts name is resolved with them, also what the message no longer says.
func TestEarlierTextsNameWhomTheyMention(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy)
	message := d.Say(t, ada, acme, d.MainChannel(t, ada, acme).Id, "lunch "+at(bobMember))
	edits(t, d, ada, acme, message, "lunch "+at(cyMember), "lunch")
	named := []string{}
	for _, member := range versions(t, d, ada, acme, message).Mentions {
		named = append(named, member.Name)
	}
	slices.Sort(named)
	if !slices.Equal(named, []string{"Bob", "Cy"}) {
		t.Errorf("the texts mention %q", named)
	}
}

// Once a message is deleted, by whatever way, nothing of what it said is left: by hand, by retention with a placeholder
// and without, and by a pod of the previous release, which does not know the table.
func TestNothingAMessageSaidOutlivesIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	general := d.MainChannel(t, ada, acme)
	keeps(t, d, acme, 30, 0)
	edited := func(text string) openapi.Message {
		t.Helper()
		message := d.Say(t, ada, acme, general.Id, "the harvest: "+text)
		edits(t, d, ada, acme, message, "the great harvest: "+text, text)
		return message
	}
	gone := func(when string, message openapi.Message, left int) {
		t.Helper()
		if got := kept(t, d); got != left {
			t.Errorf("%s: %d earlier texts are left, want %d", when, got, left)
		}
		if list, err := d.Chat.ListMessageVersions(t.Context(), ada.AccountID, acme.Id, general.Id, message.Id); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s: %+v, %v, want not_found", when, list, err)
		}
	}
	byHand, over, answered, before, stays := edited("by hand"), edited("over"), edited("answered"), edited("before"), edited("stays")
	answers(t, d, bob, acme, answered, "still talking")
	if got := kept(t, d); got != 10 {
		t.Fatalf("%d earlier texts are kept, want 10", got)
	}

	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, byHand.Id); err != nil {
		t.Fatal(err)
	}
	gone("deleted by hand", byHand, 8)

	d.SQL(t, "update messages set body = '', via = null, deleted_at = now(), edited_at = null where id = $1", before.Id)
	gone("deleted by the previous release", before, 6)

	saidBefore(t, d, 40*day, over, answered)
	expires(t, d, acme)
	gone("retention without a placeholder", over, 2)
	gone("retention with a placeholder", answered, 2)
	if got := history(t, d, ada, acme, general.Id); !slices.Equal(got, []string{"-", "-", "-", "stays"}) {
		t.Errorf("the channel says %q", got)
	}
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, general.Id, stays.Id); err != nil {
		t.Fatal(err)
	}
	if got := holding(t, d, "harvest"); len(got) != 0 {
		t.Errorf("the text is left in %q", got)
	}
}

// An edit that fails keeps nothing: what is refused leaves the message and its history as they were.
func TestARefusedEditKeepsNothing(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	d.Join(t, ada, acme, bob)
	message := d.Say(t, bob, acme, d.MainChannel(t, bob, acme).Id, "one")
	for who, text := range map[*apptest.Person]string{ada: "taken over", bob: ""} {
		if _, err := d.Chat.UpdateMessage(t.Context(), who.Principal(), acme.Id, message.ConversationId, message.Id, openapi.MessageUpdate{Body: text}); err == nil {
			t.Errorf("%s edits the message to %q", who.Name, text)
		}
	}
	if got := kept(t, d); got != 0 {
		t.Errorf("%d texts are kept", got)
	}
}
