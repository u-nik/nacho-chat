//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The words a member wants to hear of in a space (docs/specification.md 3.14). Whom they notify is tested in
// internal/chat.

func keywordsPath(space openapi.Space) string { return spacePath(space, "/members/me/keywords") }

// keywords returns the words who listens for, with the etag the header has as well.
func (a *app) keywords(t *testing.T, who *person, space openapi.Space) openapi.KeywordList {
	t.Helper()
	got := a.call(t, who, http.MethodGet, keywordsPath(space), nil)
	list := into[openapi.KeywordList](t, got, http.StatusOK)
	if tag := got.header.Get("ETag"); tag == "" || tag != list.Etag {
		t.Errorf("ETag = %q, etag = %q", tag, list.Etag)
	}
	return list
}

// listen makes these the words who listens for.
func (a *app) listen(t *testing.T, who *person, space openapi.Space, keywords ...string) openapi.KeywordList {
	t.Helper()
	got := a.call(t, who, http.MethodPut, keywordsPath(space), object{"keywords": append([]string{}, keywords...)}, ifMatch(a.keywords(t, who, space).Etag))
	list := into[openapi.KeywordList](t, got, http.StatusOK)
	if tag := got.header.Get("ETag"); tag != list.Etag {
		t.Errorf("ETag = %q, etag = %q", tag, list.Etag)
	}
	return list
}

func TestAMemberChoosesTheirKeywords(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, globex := a.space(t, ada, "acme"), a.space(t, bob, "globex")
	a.join(t, ada, acme, bob, "member")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)

	empty := a.keywords(t, bob, acme)
	if empty.Keywords == nil || len(empty.Keywords) != 0 {
		t.Fatalf("a new membership listens for %q", empty.Keywords)
	}
	list := a.listen(t, bob, acme, " Invoice ", "release  notes", "INVOICE")
	if want := []string{"Invoice", "release notes"}; !slices.Equal(list.Keywords, want) || list.Etag == empty.Etag {
		t.Errorf("list = %+v, want %q and another etag", list, want)
	}
	// Bob's tabs hear of it and load the list, nobody else learns of it, and what they hear names no word.
	for _, device := range []*tab{bobTab, bobPhone} {
		if got := device.hears(t, "keywords.changed")[0]; got.SpaceID != acme.Id {
			t.Errorf("bob heard %+v", got)
		}
	}
	if got := a.keywords(t, bob, acme); !slices.Equal(got.Keywords, list.Keywords) || got.Etag != list.Etag {
		t.Errorf("read again: %+v, want %+v", got, list)
	}
	// The same again changes nothing and tells nobody.
	a.listen(t, bob, acme, "Invoice", "release notes")
	l.quiet(t, adaTab, bobTab, bobPhone)
	// They are bob's, in this space: his own space and ada know nothing of them.
	if got := a.keywords(t, ada, acme); len(got.Keywords) != 0 {
		t.Errorf("ada listens for %q", got.Keywords)
	}
	if got := a.keywords(t, bob, globex); len(got.Keywords) != 0 {
		t.Errorf("bob listens in globex for %q", got.Keywords)
	}
	member := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	if len(member.Items) != 2 {
		t.Fatalf("%d members", len(member.Items))
	}
	if raw := a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil); strings.Contains(string(raw.body), "release notes") {
		t.Errorf("the members name bob's keywords: %s", raw.body)
	}

	// A change needs the state it was made from.
	before := a.fingerprint(t)
	put := func(keywords any, headers ...map[string]string) answer {
		t.Helper()
		return a.call(t, bob, http.MethodPut, keywordsPath(acme), object{"keywords": keywords}, headers...)
	}
	if got := put([]string{"budget"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	if got := put([]string{"budget"}, ifMatch(empty.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("with the etag of before: status %d, body %q", got.status, got.body)
	}
	for name, request := range map[string]struct {
		keywords any
		fields   []string
	}{
		"too many":     {strings.Fields(strings.Repeat("word ", 21)), []string{"keywords: too_long"}},
		"too short":    {[]string{"budget", "x"}, []string{"keywords[1]: too_short"}},
		"too long":     {[]string{strings.Repeat("x", 51)}, []string{"keywords[0]: too_long"}},
		"four words":   {[]string{"one two three four"}, []string{"keywords[0]: invalid"}},
		"several":      {[]string{"x", "budget", "?!"}, []string{"keywords[0]: too_short", "keywords[2]: invalid"}},
		"null":         {nil, []string{"keywords: required"}},
		"null in it":   {[]any{nil}, []string{"keywords[0]: required"}},
		"numbers":      {[]int{1}, nil},
		"not a list":   {"budget", nil},
		"another type": {object{"budget": true}, nil},
	} {
		got := put(request.keywords, ifMatch(list.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || (request.fields != nil && !slices.Equal(got.fields(t), request.fields)) {
			t.Errorf("%s: status %d, body %q, want the fields %v", name, got.status, got.body, request.fields)
		}
	}
	for name, body := range map[string]any{"no list": object{}, "no body": nil} {
		if got := a.call(t, bob, http.MethodPut, keywordsPath(acme), body, ifMatch(list.Etag)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
	l.quiet(t, adaTab, bobTab, bobPhone)
	if got := a.listen(t, bob, acme); len(got.Keywords) != 0 || got.Etag != empty.Etag {
		t.Errorf("without keywords: %+v", got)
	}
}

// Whoever is no active member of the space finds no list there, also with keywords of their own elsewhere; a guest has
// one like everybody.
func TestKeywordsBelongToAMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, gil, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gil"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	channel := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/channels"), object{"name": "shared"}), http.StatusCreated)
	a.guest(t, ada, acme, gil, channel.Id)
	a.listen(t, eve, globex, "invoice")
	kept := a.listen(t, bob, acme, "invoice")

	if got := a.listen(t, gil, acme, "invoice"); !slices.Equal(got.Keywords, []string{"invoice"}) {
		t.Errorf("a guest listens for %q", got.Keywords)
	}
	refused := func(what string, who *person) {
		t.Helper()
		before := a.fingerprint(t)
		for method, body := range map[string]any{http.MethodGet: nil, http.MethodPut: object{"keywords": []string{"planted"}}} {
			if got := a.call(t, who, method, keywordsPath(acme), body, ifMatch(kept.Etag)); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s, %s: status %d, body %q", what, method, got.status, got.body)
			}
		}
		if after := a.fingerprint(t); after != before {
			t.Errorf("%s: refused requests changed something", what)
		}
	}
	refused("a member of another space", eve)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	refused("a deactivated member", bob)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.keywords(t, bob, acme); got.Etag != kept.Etag {
		t.Errorf("after being deactivated and back bob listens for %q", got.Keywords)
	}
	// The end of the account takes them along like leaving does.
	if got := a.deleteAccount(t, bob, bob.email); got.status != http.StatusNoContent {
		t.Fatalf("delete account: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, bob); err != nil {
		t.Fatalf("finish the deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from notification_keywords where member_id = $1", bobMember.Id); n != 0 {
		t.Errorf("%d keywords of an account that is gone", n)
	}
	if got := a.keywords(t, eve, globex); len(got.Keywords) != 1 {
		t.Errorf("eve listens in her own space for %q", got.Keywords)
	}
}

// What a webhook or a bot posts notifies like what a person writes: over the connection, in the list and by e-mail.
func TestAWordOfAWebhookOrABotNotifies(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	secret := a.token(t, ada, acme, bot.Id, allScopes...).Secret
	alerts := a.webhook(t, ada, acme, general.Id, object{"bot": object{"name": "Alerts"}})
	a.listen(t, bob, acme, "checkout service", "deployed")
	l := a.startRealtime(t)
	bobTab := l.open(t, bob)

	alert := a.postHook(t, alerts.Url, "**Checkout** service is down")
	deployed := into[openapi.Message](t, a.botSays(t, secret, acme, general.Id, "Deployed `main`"), http.StatusCreated)
	a.postHook(t, alerts.Url, "all is well")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{
		alert.Id: openapi.NotificationKindKeyword, deployed.Id: openapi.NotificationKindKeyword,
	})
	a.hears(t, ada, map[uuid.UUID]openapi.NotificationKind{})
	for range 2 {
		if got := bobTab.awaits(t, "notification.created"); got.SpaceID != acme.Id {
			t.Errorf("bob heard %+v", got)
		}
	}
	shown := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, notificationPath(acme, alert.Id), nil), http.StatusOK)
	if shown.Title != "Alerts in #general (Acme): checkout service" || shown.Kind != openapi.NotificationKindKeyword {
		t.Errorf("the notification = %+v", shown)
	}
	// The list can be asked for them alone, together with every other kind.
	for query, want := range map[string]int{
		"kind=keyword": 2, "kind=mention": 0,
		"kind=direct&kind=mention&kind=thread&kind=message&kind=reminder&kind=keyword": 2,
	} {
		list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, "/api/v1/notifications?"+query, nil), http.StatusOK)
		if len(list.Items) != want {
			t.Errorf("%s: %d notifications, want %d", query, len(list.Items), want)
		}
	}

	// The e-mail about what stays unread counts them and names no word.
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	message := a.mails(t, bob.email, 1)[0]
	if !strings.Contains(message.Body, "– #general: 2 messages with keywords\n") || strings.Contains(message.Body, "checkout") {
		t.Errorf("e-mail = %q", message.Body)
	}
}

// The information an account is owed holds the keywords in each space; the export of a space does not.
func TestTheAccessRequestHoldsTheKeywordsAndTheSpaceExportDoesNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.listen(t, ada, acme, "Invoice", "release notes")
	a.listen(t, bob, acme, "secret of bob")

	export, raw := exportedWithBody[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 || export.Spaces[0].Membership.Keywords == nil ||
		!slices.Equal(*export.Spaces[0].Membership.Keywords, []string{"Invoice", "release notes"}) {
		t.Errorf("spaces in the export = %+v", export.Spaces)
	}
	if strings.Contains(string(raw), "secret of bob") {
		t.Error("ada's export holds bob's keywords")
	}
	_, raw = exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	for _, part := range []string{"release notes", "secret of bob", "keywords"} {
		if strings.Contains(string(raw), part) {
			t.Errorf("the export of the space holds %q", part)
		}
	}
}

// The people of the other space say a word in a shared channel: their message notifies here through its copy, and an
// edit there that takes the word out takes the notification back (docs/specification.md 3.14, 3.27).
func TestAWordInASharedChannelNotifiesInTheOtherSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.listen(t, s.tim, s.globex, "invoice")
	a.listen(t, s.mia, s.acme, "budget")

	said := a.say(t, s.ada, s.acme, s.launch.Id, "the invoice and the budget")
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("the invoice and the budget"))
	a.told(t)
	a.hears(t, s.tim, map[uuid.UUID]openapi.NotificationKind{copy.Id: openapi.NotificationKindKeyword})
	a.hears(t, s.mia, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindKeyword})
	note := into[openapi.Notification](t, a.call(t, s.tim, http.MethodGet, notificationPath(s.globex, copy.Id), nil), http.StatusOK)
	if want := "Ada in #acme-launch (Globex): invoice"; note.Title != want {
		t.Errorf("tim sees %q, want %q", note.Title, want)
	}

	into[openapi.Message](t, a.call(t, s.ada, http.MethodPatch, messagePath(s.acme, s.launch.Id, said.Id), object{"body": "the budget"}), http.StatusOK)
	a.copied(t, s.tim, s.globex, s.copy.Id, "the edit in globex", saying("the budget"))
	a.told(t)
	a.hears(t, s.tim, map[uuid.UUID]openapi.NotificationKind{})
	a.hears(t, s.mia, map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindKeyword})
}

// Marking everything as read reads what a keyword notified the member of as well, in a thread they do not follow too, for
// which no counter shows anything (docs/specification.md 3.13).
func TestMarkingAllAsReadReadsWhatAKeywordNotifiedOf(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general, team := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "team", nil)
	a.joinChannel(t, ada, acme, team.Id, bobMember.Id)
	a.listen(t, bob, acme, "invoice")
	all, inTeam := map[uuid.UUID]openapi.NotificationKind{}, map[uuid.UUID]openapi.NotificationKind{}
	for _, channel := range []uuid.UUID{general.Id, team.Id} {
		said := a.say(t, ada, acme, channel, "the invoice is here")
		root := a.say(t, ada, acme, channel, "who looks at it?")
		answered := a.reply(t, ada, acme, channel, root.Id, "the invoice first")
		for _, message := range []uuid.UUID{said.Id, answered.Id} {
			all[message] = openapi.NotificationKindKeyword
			if channel == team.Id {
				inTeam[message] = openapi.NotificationKindKeyword
			}
		}
	}
	a.told(t)
	a.hears(t, bob, all)
	listed := func(unread map[uuid.UUID]openapi.NotificationKind) {
		t.Helper()
		entries := a.activityOf(t, bob, acme, "").Items
		if len(entries) != len(all) {
			t.Errorf("the activity has %d entries, want %d", len(entries), len(all))
		}
		for _, entry := range entries {
			if _, want := unread[entry.Message.Id]; entry.Unread != want {
				t.Errorf("the activity has %q unread: %t, want %t", entry.Message.Body, entry.Unread, want)
			}
		}
	}
	listed(all)

	a.readAll(t, bob, acme, object{"conversationIds": []uuid.UUID{general.Id}})
	a.hears(t, bob, inTeam)
	listed(inTeam)
	a.readAll(t, bob, acme, object{})
	a.hears(t, bob, nil)
	listed(nil)
}
