//go:build integration

package api_test

import (
	"context"
	"image/color"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The route to what a message said before it was edited (docs/specification.md 3.7), and what other ways in and out make
// of it: an application, a shared channel, the exports, the deletion of an account. What is kept has its tests in
// internal/chat.

func versionsPath(space openapi.Space, conversation, message uuid.UUID) string {
	return messagePath(space, conversation, message) + "/versions"
}

func (a *app) versions(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID) openapi.MessageVersionList {
	t.Helper()
	return into[openapi.MessageVersionList](t, a.call(t, who, http.MethodGet, versionsPath(space, conversation, message), nil), http.StatusOK)
}

func versionTexts(list openapi.MessageVersionList) []string {
	texts := []string{}
	for _, version := range list.Items {
		texts = append(texts, version.Body)
	}
	return texts
}

// The author reads what their message said, a guest what they wrote themselves. For everybody else, the owner and a guest
// among them, the history of a message that was edited answers exactly as that of one that does not exist; the token of a
// bot is refused whatever it may do.
func TestTheHistoryOfAMessageIsItsAuthorsAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	theirs := a.say(t, g.kim, g.space, g.shared.Id, "one")
	a.edit(t, g.kim, g.space, g.shared.Id, theirs.Id, "two")
	guests := a.say(t, g.gil, g.space, g.shared.Id, "a guest")
	a.edit(t, g.gil, g.space, g.shared.Id, guests.Id, "the guest")

	if got := versionTexts(a.versions(t, g.kim, g.space, g.shared.Id, theirs.Id)); !slices.Equal(got, []string{"two", "one"}) {
		t.Errorf("kim said %q", got)
	}
	if got := versionTexts(a.versions(t, g.gil, g.space, g.shared.Id, guests.Id)); !slices.Equal(got, []string{"the guest", "a guest"}) {
		t.Errorf("the guest said %q", got)
	}
	for _, who := range []*person{g.ada, g.gil} {
		got := a.call(t, who, http.MethodGet, versionsPath(g.space, g.shared.Id, theirs.Id), nil)
		nothing := a.call(t, who, http.MethodGet, versionsPath(g.space, g.shared.Id, uuid.New()), nil)
		if !got.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, got.body) != withoutRequestID(t, nothing.body) {
			t.Errorf("%s asks what kim said: status %d, body %q; about nothing: %d %q", who.name, got.status, got.body, nothing.status, nothing.body)
		}
		// The message says that it was edited, as it always did, and nothing else.
		if message := a.message(t, who, g.space, g.shared.Id, theirs.Id); message.EditedAt == nil || message.Body != "two" {
			t.Errorf("%s reads %+v", who.name, message)
		}
	}
	elsewhere := a.space(t, g.kim, "elsewhere")
	if got := a.call(t, g.kim, http.MethodGet, versionsPath(elsewhere, g.shared.Id, theirs.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("through another Space: status %d, body %q", got.status, got.body)
	}

	// What a bot edits keeps no history, and the route is closed to its token.
	bot := a.bot(t, g.ada, g.space, "herald")
	a.addTo(t, g.ada, g.space, g.shared.Id, bot.Id)
	secret := a.token(t, g.ada, g.space, bot.Id, "messages:read", "messages:write").Secret
	before := a.count(t, "select count(*) from message_versions")
	sent := into[openapi.Message](t, a.botSays(t, secret, g.space, g.shared.Id, "deploying"), http.StatusCreated)
	into[openapi.Message](t, a.asBot(t, secret, http.MethodPatch, messagePath(g.space, g.shared.Id, sent.Id), object{"body": "deployed"}), http.StatusOK)
	if after := a.count(t, "select count(*) from message_versions"); after != before {
		t.Errorf("the edit of a bot kept %d texts", after-before)
	}
	for _, message := range []uuid.UUID{sent.Id, theirs.Id} {
		if got := a.asBot(t, secret, http.MethodGet, versionsPath(g.space, g.shared.Id, message), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("with a token: status %d, body %q", got.status, got.body)
		}
	}
}

// What a person's application edits is kept as what the person edits, and each text carries the mark the message carried
// with it.
func TestTheHistoryNamesTheApplicationThatWrote(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	general := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, general.Id, "by hand")
	assistant := a.application(t, a.connected(t, ada, true, acme).AccessToken, "")
	ask[writtenAnswer](t, assistant, "edit_message", object{"message": message.Permalink, "text": "by the assistant"})
	ask[writtenAnswer](t, assistant, "edit_message", object{"message": message.Permalink, "text": "by the assistant again"})

	list := a.versions(t, ada, acme, general.Id, message.Id)
	if got := versionTexts(list); !slices.Equal(got, []string{"by the assistant again", "by the assistant", "by hand"}) {
		t.Fatalf("the message said %q", got)
	}
	for i, want := range []string{"Assistant", "Assistant", ""} {
		via := ""
		if list.Items[i].Via != nil {
			via = *list.Items[i].Via
		}
		if via != want {
			t.Errorf("%q came via %q, want %q", list.Items[i].Body, via, want)
		}
	}
}

// The copy of a message in the other Space of a shared channel is brought up to date, and no text it had there is kept.
func TestTheCopyInASharedChannelHasNoHistory(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	message := a.say(t, s.ada, s.acme, s.launch.Id, "one")
	a.copied(t, s.tim, s.globex, s.copy.Id, "the message in the other Space", saying("one"))
	a.edit(t, s.ada, s.acme, s.launch.Id, message.Id, "two")
	copied := a.copied(t, s.tim, s.globex, s.copy.Id, "the edit in the other Space", saying("two"))
	if n := a.count(t, "select count(*) from message_versions where space_id = $1", s.globex.Id); n != 0 {
		t.Errorf("%d texts are kept in the other Space", n)
	}
	for _, who := range []*person{s.bob, s.tim} {
		if got := a.call(t, who, http.MethodGet, versionsPath(s.globex, s.copy.Id, copied.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s asks what the copy said: status %d, body %q", who.name, got.status, got.body)
		}
	}
	if got := versionTexts(a.versions(t, s.ada, s.acme, s.launch.Id, message.Id)); !slices.Equal(got, []string{"two", "one"}) {
		t.Errorf("ada said %q", got)
	}
}

// The access request carries what one's own messages said, that of nobody else. The export of the Space, which its owners
// make, says nothing of it.
func TestTheAccessRequestHasWhatOnesMessagesSaid(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	first := a.say(t, bob, acme, general.Id, "the harvest")
	a.edit(t, bob, acme, general.Id, first.Id, "the vintage")
	edited := a.edit(t, bob, acme, general.Id, first.Id, "the yield")
	never := a.say(t, bob, acme, general.Id, "never edited")
	deleted := a.say(t, bob, acme, general.Id, "a harvest nobody wants")
	a.edit(t, bob, acme, general.Id, deleted.Id, "gone")
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, deleted.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}

	// What they wrote where they no longer are belongs to it as well, although they cannot open it any more.
	vault := a.channel(t, ada, acme, "vault", object{"private": true})
	member := memberOf(t, a.members(t, ada, acme), "Bob").Id
	a.addTo(t, ada, acme, vault.Id, member)
	left := a.say(t, bob, acme, vault.Id, "behind closed doors")
	a.edit(t, bob, acme, vault.Id, left.Id, "in public")
	if got := a.call(t, bob, http.MethodDelete, conversationPath(acme, vault.Id, "/members/", member.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}

	of := func(who *person) []openapi.ExportedMessageVersion {
		t.Helper()
		export := exported[openapi.AccountExport](t, a, who, "/api/v1/account/export", "nacho-account")
		if len(export.Spaces) != 1 || export.Spaces[0].MessageVersions == nil {
			t.Fatalf("export of %s = %+v", who.name, export.Spaces)
		}
		return *export.Spaces[0].MessageVersions
	}
	got := of(bob)
	if i := slices.IndexFunc(got, func(version openapi.ExportedMessageVersion) bool { return version.MessageId == left.Id }); i < 0 || got[i].Body != "behind closed doors" || got[i].ConversationId != vault.Id {
		t.Errorf("of the channel bob left, his export has %+v", got)
	} else {
		got = slices.Delete(got, i, i+1)
	}
	if len(got) != 2 || got[0].Body != "the harvest" || got[0].Number != 1 || !got[0].AppliedAt.Equal(first.CreatedAt) ||
		got[1].Body != "the vintage" || got[1].Number != 2 || !got[1].AppliedAt.Before(*edited.EditedAt) {
		t.Fatalf("bob's export has %+v", got)
	}
	for _, version := range got {
		if version.MessageId != first.Id || version.ConversationId != general.Id || version.MessageId == never.Id {
			t.Errorf("bob's export has %+v", version)
		}
	}
	if got := of(ada); len(got) != 0 {
		t.Errorf("ada's export has %+v", got)
	}
	space := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil)
	if space.status != http.StatusOK || !strings.Contains(string(space.body), "the yield") {
		t.Fatalf("the export of the Space: status %d, body %q", space.status, space.body)
	}
	for _, word := range []string{"the harvest", "the vintage", "appliedAt"} {
		if strings.Contains(string(space.body), word) {
			t.Errorf("the export of the Space names %q", word)
		}
	}
}

// With the account goes what its messages said before, in every Space and conversation. The messages stay, and so does
// what the others said.
func TestADeletedAccountLeavesNoEarlierTexts(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme, zeta := a.space(t, ada, "acme"), a.space(t, ada, "zeta")
	a.join(t, ada, acme, mia, "member")
	a.join(t, ada, zeta, mia, "member")
	general, elsewhere := a.mainChannel(t, ada, acme), a.mainChannel(t, ada, zeta)
	first, second := a.say(t, mia, acme, general.Id, "one"), a.say(t, mia, zeta, elsewhere.Id, "one")
	a.edit(t, mia, acme, general.Id, first.Id, "two")
	a.edit(t, mia, zeta, elsewhere.Id, second.Id, "two")
	// A Space she had left before is no exception.
	old := a.space(t, ada, "old")
	formerly := a.join(t, ada, old, mia, "member")
	third := a.say(t, mia, old, a.mainChannel(t, ada, old).Id, "one")
	a.edit(t, mia, old, third.ConversationId, third.Id, "two")
	a.goes(t, ada, old, formerly.Id)
	stays := a.say(t, ada, acme, general.Id, "one")
	a.edit(t, ada, acme, general.Id, stays.Id, "two")

	// Without the reference that takes what is left: the job removes everything in the Spaces itself.
	a.sql(t, "alter table message_versions drop constraint message_versions_account_id_fkey")
	if got := a.deleteAccount(t, mia, mia.email); got.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from message_versions where message_id <> $1", stays.Id); n != 0 {
		t.Errorf("%d earlier texts of Mia are left", n)
	}
	if got := a.message(t, ada, acme, general.Id, first.Id); got.Body != "two" || got.DeletedAt != nil {
		t.Errorf("Mia's message is %+v", got)
	}
	if got := versionTexts(a.versions(t, ada, acme, general.Id, stays.Id)); !slices.Equal(got, []string{"two", "one"}) {
		t.Errorf("ada said %q", got)
	}
}

// A worker of the previous release does not know the earlier texts and leaves them in the Spaces, as the row here in one
// that Mia is no member of: they go with the row of the account.
func TestNoEarlierTextOutlivesTheRowOfItsAccount(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	said := a.say(t, ada, acme, a.mainChannel(t, ada, acme).Id, "two")
	a.sql(t, "insert into message_versions (space_id, message_id, account_id, number, body, applied_at) values ($1, $2, $3, 1, 'one', now())",
		acme.Id, said.Id, mia.id)

	if got := a.deleteAccount(t, mia, mia.email); got.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from message_versions"); n != 0 {
		t.Errorf("%d earlier texts of Mia are left", n)
	}
}

// An edit holds the account of its author before it waits for anything else, so the deletion of the account waits for
// it and finds what it kept. Otherwise the edit would come for the account last, against the order of locks.
func TestTheDeletionOfAnAccountWaitsForAnEdit(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	direct := a.direct(t, ada, acme, miaMember.Id)
	said := a.say(t, mia, acme, direct.Id, "one")

	holder := a.database.Owner(t)
	tx, err := holder.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var pid int32
	if err := tx.QueryRow(t.Context(), "select pg_backend_pid() from conversations where id = $1 for update", direct.Id).Scan(&pid); err != nil {
		t.Fatal(err)
	}
	edited, deleted := make(chan answer, 1), make(chan answer, 1)
	go func() {
		edited <- a.call(t, mia, http.MethodPatch, messagePath(acme, direct.Id, said.Id), object{"body": "two"})
	}()
	a.blockedBy(t, holder)
	go func() { deleted <- a.deleteAccount(t, mia, mia.email) }()
	eventually(t, "the deletion waiting for the edit", func() bool {
		return a.count(t, `select count(*) from pg_locks l, unnest(pg_blocking_pids(l.pid)) edit
			where not l.granted and $1 = any (pg_blocking_pids(edit))`, pid) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := <-edited; got.status != http.StatusOK {
		t.Errorf("edit: status %d, body %q", got.status, got.body)
	}
	if got := <-deleted; got.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from message_versions"); n != 1 {
		t.Errorf("%d earlier texts before the deletion is done", n)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from message_versions"); n != 0 {
		t.Errorf("%d earlier texts of Mia are left", n)
	}
	if got := a.message(t, ada, acme, direct.Id, said.Id); got.Body != "two" {
		t.Errorf("the message says %q", got.Body)
	}
}

// An emoji that is removed stays while an earlier text shows it: the author can still bring that text back.
func TestARemovedEmojiStaysWhileAnEarlierTextShowsIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	parrot := a.customEmoji(t, ada, acme, "parrot", asPNG(t, plain(64, 64, color.NRGBA{R: 200, A: 255})))
	message := a.say(t, ada, acme, general.Id, "hello "+emojiToken(parrot.Id))
	a.edit(t, ada, acme, general.Id, message.Id, "hello")
	a.removeEmoji(t, ada, acme, parrot.Id)

	a.cleanUpEmoji(t)
	list := a.versions(t, ada, acme, general.Id, message.Id)
	if len(list.CustomEmoji) != 1 || list.CustomEmoji[0].Name != "parrot" {
		t.Errorf("the texts show %+v", list.CustomEmoji)
	}
	if got := a.call(t, ada, http.MethodGet, parrot.ImageUrl, nil); got.status != http.StatusOK {
		t.Errorf("the picture of an emoji of an earlier text: status %d", got.status)
	}
	if restored := a.edit(t, ada, acme, general.Id, message.Id, list.Items[1].Body); !slices.Equal(customEmojiOf(restored), []string{"parrot"}) {
		t.Errorf("brought back, the message names %v", customEmojiOf(restored))
	}
	a.edit(t, ada, acme, general.Id, message.Id, "hello")
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, message.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.cleanUpEmoji(t)
	if got := a.call(t, ada, http.MethodGet, parrot.ImageUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture once no text shows it: status %d", got.status)
	}
}
