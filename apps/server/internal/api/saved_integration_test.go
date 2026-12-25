//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func savedPath(space openapi.Space, rest ...string) string {
	return spacePath(space, "/saved-messages"+strings.Join(rest, ""))
}

// saves saves a message for who, with a reminder if there is a time.
func (a *app) saves(t *testing.T, who *person, space openapi.Space, message uuid.UUID, body object) openapi.SavedMessage {
	t.Helper()
	return into[openapi.SavedMessage](t, a.call(t, who, http.MethodPut, savedPath(space, "/", message.String()), body), http.StatusCreated)
}

// savedOf returns a page of what who has saved.
func (a *app) savedOf(t *testing.T, who *person, space openapi.Space, query string) openapi.SavedMessageList {
	t.Helper()
	return into[openapi.SavedMessageList](t, a.call(t, who, http.MethodGet, savedPath(space)+query, nil), http.StatusOK)
}

// marksOf returns the entries of who without their messages.
func (a *app) marksOf(t *testing.T, who *person, space openapi.Space) []openapi.SavedMessageMark {
	t.Helper()
	return into[openapi.SavedMessageMarkList](t, a.call(t, who, http.MethodGet, spacePath(space, "/saved-message-marks"), nil), http.StatusOK).Items
}

// comesDue lets the time of every reminder come, as a clock would: the worker reminds now.
func (a *app) comesDue(t *testing.T) {
	t.Helper()
	a.sql(t, "update saved_messages set remind_at = now() - interval '1 second' where job_id is not null")
	a.sql(t, "update river.river_job set scheduled_at = now(), state = 'available' where kind = 'saved_message_reminder' and state = 'scheduled'")
}

func TestAMessageIsSavedForOneselfOnEveryDevice(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	first, second, third := a.say(t, ada, acme, general.Id, "one"), a.say(t, ada, acme, general.Id, "two"), a.say(t, ada, acme, general.Id, "three")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)
	path := savedPath(acme, "/", first.Id.String())

	created := a.call(t, bob, http.MethodPut, path, object{})
	saved := into[openapi.SavedMessage](t, created, http.StatusCreated)
	if got := created.header.Get("Location"); got != path {
		t.Errorf("Location = %q, want %q", got, path)
	}
	if got := created.header.Get("ETag"); got == "" || got != saved.Etag {
		t.Errorf("ETag = %q, the body says %q", got, saved.Etag)
	}
	if saved.Message.Id != first.Id || saved.Message.Body != "one" || saved.RemindAt != nil || saved.Due {
		t.Errorf("saved = %+v", saved)
	}
	// Every device of the member learns of it, nobody else: neither who wrote the message nor who owns the space.
	for _, device := range []*tab{bobTab, bobPhone} {
		if got := device.hears(t, "saved.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != uuid.Nil || got.MessageID != uuid.Nil {
			t.Errorf("bob heard %+v", got)
		}
	}
	l.quiet(t, adaTab, bobTab, bobPhone)
	// The same request again, as after an answer that did not arrive: the one there is, and nothing new.
	again := a.call(t, bob, http.MethodPut, path, object{})
	if got := into[openapi.SavedMessage](t, again, http.StatusOK); got.Etag != saved.Etag || again.header.Get("ETag") != saved.Etag || again.header.Get("Location") != "" {
		t.Errorf("saved again = %+v", got)
	}
	l.quiet(t, bobTab, bobPhone)

	at := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	changed := a.call(t, bob, http.MethodPut, path, object{"remindAt": at}, ifMatch(saved.Etag))
	reminded := into[openapi.SavedMessage](t, changed, http.StatusOK)
	if reminded.RemindAt == nil || !reminded.RemindAt.Equal(at) || reminded.Etag == saved.Etag || changed.header.Get("ETag") != reminded.Etag {
		t.Errorf("with a reminder = %+v", reminded)
	}
	bobTab.hears(t, "saved.changed")
	bobPhone.hears(t, "saved.changed")
	for name, test := range map[string]struct {
		got    answer
		status int
		code   string
	}{
		"without a version":        {a.call(t, bob, http.MethodPut, path, object{"remindAt": nil}), http.StatusPreconditionRequired, "precondition_required"},
		"with an old version":      {a.call(t, bob, http.MethodPut, path, object{"remindAt": nil}, ifMatch(saved.Etag)), http.StatusPreconditionFailed, "precondition_failed"},
		"an entry that is not one": {a.call(t, bob, http.MethodPut, savedPath(acme, "/", second.Id.String()), object{}, ifMatch(`"1"`)), http.StatusPreconditionFailed, "precondition_failed"},
		"too soon":                 {a.call(t, bob, http.MethodPut, path, object{"remindAt": time.Now().Add(30 * time.Second)}, ifMatch(reminded.Etag)), http.StatusBadRequest, "invalid_request"},
		"no time":                  {a.call(t, bob, http.MethodPut, path, object{"remindAt": 5}, ifMatch(reminded.Etag)), http.StatusBadRequest, "invalid_request"},
	} {
		if !test.got.failed(t, test.status, test.code) {
			t.Errorf("%s: status %d, body %q", name, test.got.status, test.got.body)
		}
	}
	shown := a.call(t, bob, http.MethodGet, path, nil)
	if got := into[openapi.SavedMessage](t, shown, http.StatusOK); got.Etag != reminded.Etag || shown.header.Get("ETag") != got.Etag || got.Message.Id != first.Id {
		t.Errorf("read = %+v", got)
	}

	// The list, the latest entry first and page by page, and all entries at once without their messages.
	a.saves(t, bob, acme, second.Id, object{})
	a.saves(t, bob, acme, third.Id, object{"remindAt": at})
	var listed []uuid.UUID
	query := "?limit=2"
	for range 2 {
		page := a.savedOf(t, bob, acme, query)
		for _, item := range page.Items {
			listed = append(listed, item.Message.Id)
		}
		if page.NextCursor == nil {
			break
		}
		query = "?limit=2&cursor=" + url.QueryEscape(*page.NextCursor)
	}
	if want := []uuid.UUID{third.Id, second.Id, first.Id}; !slices.Equal(listed, want) {
		t.Errorf("listed %v, want %v", listed, want)
	}
	marks := a.marksOf(t, bob, acme)
	if len(marks) != 3 || marks[0].MessageId != third.Id || marks[0].RemindAt == nil || marks[1].RemindAt != nil ||
		marks[2].Etag != reminded.Etag || marks[2].ConversationId != general.Id || marks[2].Due {
		t.Errorf("marks = %+v", marks)
	}

	if got := a.call(t, bob, http.MethodDelete, path, nil); got.status != http.StatusNoContent {
		t.Fatalf("done: status %d, body %q", got.status, got.body)
	}
	bobPhone.awaits(t, "saved.changed")
	for name, got := range map[string]answer{
		"done once more": a.call(t, bob, http.MethodDelete, path, nil), "read": a.call(t, bob, http.MethodGet, path, nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	l.quiet(t, adaTab)
}

// Whose entry it is not learns nothing of it: the answers are those for a message nobody saved, for another member, for
// who owns the space, and for somebody from another space.
func TestSavedMessagesAreTheirMembersAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	a.space(t, eve, "globex")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	said, other := a.say(t, ada, acme, general.Id, "one"), a.say(t, ada, acme, general.Id, "two")
	saved := a.saves(t, bob, acme, said.Id, object{"remindAt": time.Now().Add(time.Hour)})
	a.comesDue(t)
	eventually(t, "the reminder", func() bool { return len(a.heardOf(t, bob)) == 1 })

	for _, who := range []*person{ada, cy, eve} {
		for name, request := range map[string]struct {
			method, rest string
			body         any
		}{
			"read": {http.MethodGet, "", nil}, "change": {http.MethodPut, "", object{"remindAt": nil}},
			"done": {http.MethodDelete, "", nil}, "the reminder": {http.MethodGet, "/notification", nil},
		} {
			if name == "change" && who != eve {
				// They may save the message themselves, which tells them nothing either; with the version of bob's entry
				// they change none.
				got := a.call(t, who, request.method, savedPath(acme, "/", said.Id.String()), request.body, ifMatch(saved.Etag))
				none := a.call(t, who, request.method, savedPath(acme, "/", other.Id.String()), request.body, ifMatch(saved.Etag))
				if !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") || withoutRequestID(t, got.body) != withoutRequestID(t, none.body) {
					t.Errorf("change by %s: status %d, body %q", who.name, got.status, got.body)
				}
				continue
			}
			got := a.call(t, who, request.method, savedPath(acme, "/", said.Id.String(), request.rest), request.body)
			none := a.call(t, who, request.method, savedPath(acme, "/", other.Id.String(), request.rest), request.body)
			if !got.failed(t, http.StatusNotFound, "not_found") || withoutRequestID(t, got.body) != withoutRequestID(t, none.body) {
				t.Errorf("%s by %s: status %d, body %q, want what nothing answers: %q", name, who.name, got.status, got.body, none.body)
			}
		}
		if len(a.heardOf(t, who)) != 0 {
			t.Errorf("%s was notified", who.name)
		}
	}
	for _, who := range []*person{ada, cy} {
		if got := a.savedOf(t, who, acme, ""); len(got.Items) != 0 || len(a.marksOf(t, who, acme)) != 0 {
			t.Errorf("%s lists %+v", who.name, got.Items)
		}
	}
	for _, path := range []string{"/saved-messages", "/saved-message-marks"} {
		if got := a.call(t, eve, http.MethodGet, spacePath(acme, path), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("eve lists %s: status %d, body %q", path, got.status, got.body)
		}
	}
	if got := a.savedOf(t, bob, acme, "?due=true"); len(got.Items) != 1 || got.Items[0].Etag != saved.Etag || !got.Items[0].Due {
		t.Errorf("bob's entry after the attempts of the others = %+v", got.Items)
	}
	if got := a.savedOf(t, bob, acme, "?due=false"); len(got.Items) != 0 {
		t.Errorf("not due are %+v", got.Items)
	}
}

// A reminder reaches the member through every channel: their open pages, and their browsers while they are not connected.
// What it shows, both ask.
func TestAReminderReachesThePagesAndTheBrowsersOfTheMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "the numbers, please")
	if got := a.call(t, bob, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.Endpoint("laptop")}); got.status != http.StatusOK {
		t.Fatalf("subscribe: status %d", got.status)
	}
	if got := a.readState(t, bob, acme, general.Id, said.Seq); got.status != http.StatusOK {
		t.Fatalf("read: status %d", got.status)
	}
	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)
	saved := a.saves(t, bob, acme, said.Id, object{"remindAt": time.Now().Add(time.Hour)})
	bobTab.hears(t, "saved.changed")
	a.startWorker(t)
	a.comesDue(t)
	heard := bobTab.hears(t, "saved.changed", "notification.created")[1]
	if heard.SpaceID != acme.Id || heard.ConversationID != general.Id || heard.MessageID != said.Id || heard.Message != nil {
		t.Errorf("bob heard %+v", heard)
	}
	eventually(t, "the push", func() bool { return a.pushes.Pushed("laptop") == 1 })
	list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, "/api/v1/notifications?kind=reminder&kind=mention&kind=direct&kind=thread&kind=message", nil), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].Kind != openapi.NotificationKindReminder || list.Items[0].MessageId != said.Id {
		t.Fatalf("notifications = %+v", list.Items)
	}
	note := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, savedPath(acme, "/", said.Id.String(), "/notification"), nil), http.StatusOK)
	if note.Title != "Reminder: Ada in #"+general.Name+" (Acme)" || note.Body != "the numbers, please" || note.Permalink != said.Permalink ||
		!note.CreatedAt.Equal(list.Items[0].CreatedAt) {
		t.Errorf("the reminder shows %+v", note)
	}
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"locale": "de"}, ifMatch(accountTag(t, a, bob))); got.status != http.StatusOK {
		t.Fatalf("language: status %d, body %q", got.status, got.body)
	}
	german := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, savedPath(acme, "/", said.Id.String(), "/notification"), nil), http.StatusOK)
	if want := "Erinnerung: Ada in #" + general.Name + " (Acme)"; german.Title != want {
		t.Errorf("in German the title is %q, want %q", german.Title, want)
	}

	// Connected, nobody is woken: the page hears it.
	a.presence.Set(bobMember.Id, openapi.Online)
	saved = into[openapi.SavedMessage](t, a.call(t, bob, http.MethodPut, savedPath(acme, "/", said.Id.String()),
		object{"remindAt": time.Now().Add(time.Hour)}, ifMatch(saved.Etag)), http.StatusOK)
	bobTab.hears(t, "saved.changed")
	a.comesDue(t)
	bobTab.hears(t, "saved.changed", "notification.created")
	if n := a.count(t, "select count(*) from river.river_job where kind = 'push_wake'"); n != 1 || a.pushes.Pushed("laptop") != 1 {
		t.Errorf("%d pushes, the laptop was woken %d times, want still 1", n, a.pushes.Pushed("laptop"))
	}
	l.quiet(t, adaTab, bobTab)

	// The message goes, and with it the entry: the member hears of both.
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d", got.status)
	}
	bobTab.awaits(t, "saved.changed")
	if len(a.marksOf(t, bob, acme)) != 0 || len(a.heardOf(t, bob)) != 0 {
		t.Error("the entry outlived its message")
	}
}

func accountTag(t *testing.T, a *app, who *person) string {
	t.Helper()
	account, _ := a.account(t, who)
	return account.Etag
}

// The export of an account names what its owner saved, that of a space does not.
func TestTheExportOfAnAccountHasItsSavedMessages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "later")
	saved := a.saves(t, bob, acme, said.Id, object{"remindAt": time.Now().Add(time.Hour)})

	of := func(who *person) []openapi.ExportedSavedMessage {
		t.Helper()
		export := exported[openapi.AccountExport](t, a, who, "/api/v1/account/export", "nacho-account")
		if len(export.Spaces) != 1 || export.Spaces[0].SavedMessages == nil {
			t.Fatalf("export of %s = %+v", who.name, export.Spaces)
		}
		return *export.Spaces[0].SavedMessages
	}
	if got := of(bob); len(got) != 1 || got[0].MessageId != said.Id || got[0].ConversationId != general.Id ||
		!got[0].SavedAt.Equal(saved.SavedAt) || got[0].RemindAt == nil || !got[0].RemindAt.Equal(*saved.RemindAt) {
		t.Errorf("bob's export has %+v", got)
	}
	if got := of(ada); len(got) != 0 {
		t.Errorf("ada's export has %+v", got)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil); got.status != http.StatusOK || strings.Contains(string(got.body), "remindAt") {
		t.Errorf("the export of the space: status %d, names saved messages: %t", got.status, strings.Contains(string(got.body), "remindAt"))
	}
}
