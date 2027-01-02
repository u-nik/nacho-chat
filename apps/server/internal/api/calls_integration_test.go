//go:build integration

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/media/mediatest"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

func (a *app) startCall(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) openapi.Call {
	t.Helper()
	started := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/calls"), nil)
	if started.status != http.StatusCreated && started.status != http.StatusOK {
		t.Fatalf("%s starts a call: status %d, body %q", who.name, started.status, started.body)
	}
	return into[openapi.Call](t, started, started.status)
}

// checkCallsNow makes the next check of the running calls due now, once the last one has put it off. A job that is only
// due, still scheduled, waits up to five seconds more until River's scheduler comes by.
func (a *app) checkCallsNow(t *testing.T) {
	t.Helper()
	eventually(t, "a check of a call waiting", func() bool {
		return a.count(t, `with due as (
			update river.river_job set state = 'available', scheduled_at = now() where kind = 'call_check' and state = 'scheduled' returning 1)
			select count(*) from due`) > 0
	})
}

// callsChecked waits until a check made due has run and put off the next one.
func (a *app) callsChecked(t *testing.T) {
	t.Helper()
	eventually(t, "the check of a call done", func() bool {
		return a.count(t, `select count(*) from river.river_job
			where kind = 'call_check' and state = 'scheduled' and scheduled_at > now() + interval '30 seconds'`) > 0
	})
}

func callPath(space openapi.Space, conversation, call uuid.UUID, rest ...string) string {
	return conversationPath(space, conversation, append([]string{"/calls/", call.String()}, rest...)...)
}

func (a *app) callToken(t *testing.T, who *person, space openapi.Space, conversation, call uuid.UUID) answer {
	t.Helper()
	return a.call(t, who, http.MethodPost, callPath(space, conversation, call, "/tokens"), nil)
}

// room is the name of the room of a call at the media server.
func room(space openapi.Space, conversation, call uuid.UUID) string {
	return space.Id.String() + "." + conversation.String() + "." + call.String()
}

// report sends what the media server reports to the internal port of api.
func (a *app) report(t *testing.T, sent mediatest.Report) int {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, api.CallEventsPath, bytes.NewReader(sent.Body))
	request.Header.Set("Authorization", sent.Authorization)
	request.Header.Set("Content-Type", "application/webhook+json")
	recorder := httptest.NewRecorder()
	a.internal.ServeHTTP(recorder, request)
	return recorder.Code
}

// enter puts the member into the room of a call and reports it, as joining in the browser does.
func (a *app) enter(t *testing.T, room string, member uuid.UUID) mediatest.Participant {
	t.Helper()
	p := a.livekit.Join(room, member.String())
	if code := a.report(t, mediatest.Joined(room, p)); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	return p
}

// exit takes a session out of the room of a call and reports it.
func (a *app) exit(t *testing.T, room string, p mediatest.Participant) {
	t.Helper()
	a.livekit.Leave(room, p)
	if code := a.report(t, mediatest.Left(room, p)); code != http.StatusOK {
		t.Fatalf("report of leaving: status %d", code)
	}
}

func presentIDs(call *openapi.Call) []uuid.UUID {
	ids := []uuid.UUID{}
	if call == nil {
		return ids
	}
	for _, member := range call.Present {
		ids = append(ids, member.Id)
	}
	return ids
}

// A call runs from its start until the last person has left: the conversation shows who is in it, and the history
// keeps one entry that says how long it took and how many took part (docs/specification.md 3.29).
func TestACallRunsUntilTheLastPersonLeaves(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	adaMember := acme.Membership.MemberId
	miaMember := a.join(t, ada, acme, mia, "member").Id
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	adaTab, miaTab, eveTab := l.open(t, ada), l.open(t, mia), l.open(t, eve)

	started := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/calls"), nil)
	call := into[openapi.Call](t, started, http.StatusCreated)
	if call.EndedAt != nil || call.People != 0 || len(call.Present) != 0 || call.ConversationId != general.Id || call.MessageId == uuid.Nil {
		t.Fatalf("new call: %+v", call)
	}
	for _, b := range []*tab{adaTab, miaTab} {
		heard := b.hears(t, "message.created", "call.changed")
		if m := heard[0].Message; m == nil || m.Kind != openapi.CallEntry || m.Body != "" || m.Call == nil || m.Call.Id != call.Id || m.Author.Id != adaMember {
			t.Errorf("%s heard of the entry %+v", b.who.name, heard[0].Message)
		}
		if heard[1].ConversationID != general.Id || heard[1].CallID != call.Id {
			t.Errorf("%s heard %+v", b.who.name, heard[1])
		}
	}
	l.quiet(t, adaTab, miaTab, eveTab)
	// A second start joins the first.
	again := into[openapi.Call](t, a.call(t, mia, http.MethodPost, conversationPath(acme, general.Id, "/calls"), nil), http.StatusOK)
	if again.Id != call.Id {
		t.Errorf("a second start began call %s next to %s", again.Id, call.Id)
	}
	l.quiet(t, adaTab, miaTab)

	// Whoever joins gets a token for the room of this call alone, as themselves.
	token := into[openapi.CallToken](t, a.callToken(t, mia, acme, general.Id, call.Id), http.StatusOK)
	claims := mediatest.Claims(token.Token)
	video, _ := claims["video"].(map[string]any)
	name := room(acme, general.Id, call.Id)
	if token.Url != "wss://calls.nacho.example" || claims["sub"] != miaMember.String() || claims["name"] != "Mia" || video["room"] != name || video["roomJoin"] != true {
		t.Errorf("token %+v with claims %v", token, claims)
	}
	if until := time.Until(token.ExpiresAt); until <= 0 || until > 3*time.Minute {
		t.Errorf("the token holds until %v", token.ExpiresAt)
	}

	miaIn := a.enter(t, name, miaMember)
	for _, b := range []*tab{adaTab, miaTab} {
		b.hears(t, "call.changed")
	}
	adaIn := a.enter(t, name, adaMember)
	adaTab.hears(t, "call.changed")
	miaTab.hears(t, "call.changed")
	shown := a.conversation(t, ada, acme, general.Id).Call
	if shown == nil || shown.Id != call.Id || shown.People != 2 || !sameIDs(presentIDs(shown), []uuid.UUID{miaMember, adaMember}) {
		t.Fatalf("the conversation shows the call %+v", shown)
	}
	listed := a.conversations(t, mia, acme)
	if i := slices.IndexFunc(listed, func(c openapi.Conversation) bool { return c.Id == general.Id }); i < 0 || listed[i].Call == nil || listed[i].Call.Id != call.Id {
		t.Errorf("the list of conversations does not show the call")
	}

	// A lost connection: ada comes back with a new session, and the report that the old one left does not take her
	// out.
	a.livekit.Leave(name, adaIn)
	adaAgain := a.enter(t, name, adaMember)
	if code := a.report(t, mediatest.Left(name, adaIn)); code != http.StatusOK {
		t.Fatalf("report: %d", code)
	}
	a.exit(t, name, miaIn)
	if got := presentIDs(a.conversation(t, mia, acme, general.Id).Call); !slices.Equal(got, []uuid.UUID{adaMember}) {
		t.Errorf("after mia left, present: %v", got)
	}
	l.quiet(t, eveTab)

	// The last one leaves, the media server closes the room: the call has ended, and its entry says so.
	a.exit(t, name, adaAgain)
	a.livekit.Finish(name)
	if code := a.report(t, mediatest.Finished(name)); code != http.StatusOK {
		t.Fatalf("report of the end: %d", code)
	}
	for _, b := range []*tab{adaTab, miaTab} {
		for {
			if heard := b.next(t); heard.Type == "message.updated" {
				if m := heard.Message; m == nil || m.Call == nil || m.Call.EndedAt == nil || m.Call.People != 2 {
					t.Errorf("%s heard of the entry %+v", b.who.name, heard.Message)
				}
				break
			}
		}
	}
	if shown := a.conversation(t, ada, acme, general.Id).Call; shown != nil {
		t.Errorf("an ended call still shows: %+v", shown)
	}
	history := a.history(t, mia, acme, general.Id, "")
	entry := history[len(history)-1]
	if entry.Kind != openapi.CallEntry || entry.Call == nil || entry.Call.EndedAt == nil || entry.Call.People != 2 || len(entry.Call.Present) != 0 {
		t.Fatalf("the entry of the call: %+v", entry.Call)
	}
	if entry.Call.EndedAt.Before(entry.Call.StartedAt) {
		t.Errorf("the call ended at %v, before it started at %v", entry.Call.EndedAt, entry.Call.StartedAt)
	}
	if got := a.callToken(t, mia, acme, general.Id, call.Id); !got.failed(t, http.StatusConflict, "call_ended") {
		t.Errorf("token for an ended call: status %d, body %q", got.status, got.body)
	}
	// Nobody edits the entry.
	if got := a.call(t, ada, http.MethodPatch, messagePath(acme, general.Id, entry.Id), object{"body": "rewritten"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("edit of the entry: status %d, body %q", got.status, got.body)
	}
	// The next start is another call.
	if next := a.startCall(t, mia, acme, general.Id); next.Id == call.Id {
		t.Error("a start after the end joined the ended call")
	}
	l.quiet(t, eveTab)
}

// Only who belongs to a conversation calls there, as only they read it; and a call takes as many people as the
// installation allows.
func TestACallIsForTheMembersOfItsConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob, cy, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	adaMember := acme.Membership.MemberId
	miaMember := a.join(t, ada, acme, mia, "member").Id
	bobMember := a.join(t, ada, acme, bob, "member").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	globex := a.space(t, eve, "globex")
	lounge := a.channel(t, ada, acme, "lounge", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})

	// A public channel mia has not joined: forbidden, as reading it. A private one she is not in: not found.
	if got := a.call(t, mia, http.MethodPost, conversationPath(acme, lounge.Id, "/calls"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("start in a channel mia has not joined: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodPost, conversationPath(acme, secret.Id, "/calls"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("start in a private channel of others: status %d, body %q", got.status, got.body)
	}
	call := a.startCall(t, ada, acme, lounge.Id)
	if got := a.callToken(t, mia, acme, lounge.Id, call.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("token for a channel mia has not joined: status %d, body %q", got.status, got.body)
	}
	// A call is found only in its own conversation, and only in its own space.
	general := a.mainChannel(t, ada, acme)
	if got := a.callToken(t, ada, acme, general.Id, call.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("token for a call of another conversation: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, eve, http.MethodPost, callPath(globex, lounge.Id, call.Id, "/tokens"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("token for a call of another space: status %d, body %q", got.status, got.body)
	}

	// Full: as many people as the installation allows are in it. Whoever is in it already may join again.
	for _, who := range []*person{mia, bob, cy} {
		a.addTo(t, ada, acme, lounge.Id, map[*person]uuid.UUID{mia: miaMember, bob: bobMember, cy: cyMember}[who])
	}
	name := room(acme, lounge.Id, call.Id)
	for _, member := range []uuid.UUID{adaMember, miaMember, bobMember} {
		a.enter(t, name, member)
	}
	if got := a.callToken(t, cy, acme, lounge.Id, call.Id); !got.failed(t, http.StatusConflict, "call_full") {
		t.Errorf("token for a full call: status %d, body %q", got.status, got.body)
	}
	if got := a.callToken(t, bob, acme, lounge.Id, call.Id); got.status != http.StatusOK {
		t.Errorf("bob joins again: status %d, body %q", got.status, got.body)
	}

	// An archived channel takes no call, and none that runs there takes anybody in.
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, lounge.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := a.callToken(t, bob, acme, lounge.Id, call.Id); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("token in an archived channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, lounge.Id, "/calls"), nil); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("start in an archived channel: status %d, body %q", got.status, got.body)
	}
}

// Whoever may no longer be in a call is taken out of its room: who leaves its conversation or the Space, who is
// deactivated, and who joined with a token from before.
func TestWhoMayNoLongerBeInACallIsTakenOut(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob, cy := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	bobMember := a.join(t, ada, acme, bob, "member").Id
	cyMember := a.join(t, ada, acme, cy, "member").Id
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	a.addTo(t, ada, acme, secret.Id, miaMember)
	general := a.mainChannel(t, ada, acme)

	inSecret := a.startCall(t, ada, acme, secret.Id)
	secretRoom := room(acme, secret.Id, inSecret.Id)
	a.enter(t, secretRoom, miaMember)
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, secret.Id, miaMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove from channel: status %d, body %q", got.status, got.body)
	}
	removed := func(room string, member uuid.UUID) func() bool {
		return func() bool { return slices.Contains(a.livekit.Removed(), room+" "+member.String()) }
	}
	eventually(t, "mia out of the call of the channel she left", removed(secretRoom, miaMember))
	// Bob never belonged to the channel: the media server reports him all the same, as with a token from before he
	// left. He is taken out at once.
	a.enter(t, secretRoom, bobMember)
	eventually(t, "bob out of the call of a channel he is not in", removed(secretRoom, bobMember))
	if got := presentIDs(a.conversation(t, ada, acme, secret.Id).Call); slices.Contains(got, bobMember) {
		t.Errorf("bob counts as present: %v", got)
	}

	inGeneral := a.startCall(t, ada, acme, general.Id)
	generalRoom := room(acme, general.Id, inGeneral.Id)
	a.enter(t, generalRoom, bobMember)
	a.enter(t, generalRoom, cyMember)
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove from space: status %d, body %q", got.status, got.body)
	}
	eventually(t, "bob out of the call of the space he left", removed(generalRoom, bobMember))
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	eventually(t, "cy out of the call when deactivated", removed(generalRoom, cyMember))
	// A guest whose end date has come leaves the call with the Space.
	gus := a.person(t, "gus")
	gusMember := a.guest(t, ada, acme, gus, secret.Id).Id
	a.enter(t, secretRoom, gusMember)
	a.sql(t, "update memberships set guest_until = now() - interval '1 minute' where id = $1", gusMember)
	a.expireGuests(t)
	eventually(t, "gus out of the call when his time as a guest ended", removed(secretRoom, gusMember))
	if slices.ContainsFunc(a.livekit.Removed(), func(r string) bool { return r == generalRoom+" "+acme.Membership.MemberId.String() }) {
		t.Error("ada was taken out of the call as well")
	}
}

// joinCall joins the room of a call with a token who gets for it, as the browser does, and reports it.
func (a *app) joinCall(t *testing.T, who *person, space openapi.Space, conversation, call uuid.UUID) mediatest.Participant {
	t.Helper()
	name, p := a.livekit.JoinWith(t, into[openapi.CallToken](t, a.callToken(t, who, space, conversation, call), http.StatusOK).Token)
	if name != room(space, conversation, call) {
		t.Fatalf("the token opens the room %q", name)
	}
	if code := a.report(t, mediatest.Joined(name, p)); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	return p
}

// device signs who in on one more device, under a sign-in of its own at the provider.
func (a *app) device(t *testing.T, who *person, sid string) *person {
	t.Helper()
	tokens := authtest.Tokens("kc-"+who.name, who.email, "refresh-"+sid)
	tokens.SessionID = sid
	device := &person{name: who.name, email: who.email, client: a.browser(t), id: who.id}
	a.signInWith(t, device.client, tokens)
	return device
}

// workNow queues a periodic job that is due only later, for the worker to work now.
func (a *app) workNow(t *testing.T, args river.JobArgs) {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.Insert(context.Background(), args, nil); err != nil {
		t.Fatal(err)
	}
}

// leavesDone waits until every removal from a call that is queued has been worked.
func (a *app) leavesDone(t *testing.T) {
	t.Helper()
	eventually(t, "the removals from calls worked", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'call_leave' and state <> 'completed'") == 0
	})
}

// Whatever ends a session takes whoever joined a call with it out of the room, and nobody else: not the others in the
// call, and not the same person where they are in it with another session (docs/specification.md 3.29).
func TestTheEndOfASessionEndsTheCallJoinedWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	adaMember := acme.Membership.MemberId
	miaMember := a.join(t, ada, acme, mia, "member").Id
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	adaIn := a.joinCall(t, ada, acme, general.Id, call.Id)
	a.idp.LogoutTokens = map[string]auth.LogoutToken{}
	// The owner's connection belongs to the whole test, not to the first case that asks for it.
	a.sql(t, "select 1")

	signOut := func(t *testing.T, device *person) {
		t.Helper()
		if got := a.call(t, device, http.MethodDelete, "/api/v1/session", nil); got.status != http.StatusNoContent {
			t.Fatalf("sign out: status %d, body %q", got.status, got.body)
		}
	}
	sessionOf := "(select id from sessions where keycloak_session_id = 'test:' || $1)"
	for way, end := range map[string]func(t *testing.T, device *person, sid string){
		"signing out": func(t *testing.T, device *person, _ string) { signOut(t, device) },
		"the provider reporting the end": func(t *testing.T, _ *person, sid string) {
			a.idp.LogoutTokens[sid] = auth.LogoutToken{Subject: "kc-mia", SessionID: sid}
			if response := a.backchannelLogout(sid); response.Code != http.StatusOK {
				t.Fatalf("logout over the back channel: status %d", response.Code)
			}
		},
		"the provider refusing to renew it": func(t *testing.T, device *person, sid string) {
			a.sql(t, "update sessions set token_expires_at = now() - interval '1 second' where id = "+sessionOf, sid)
			if got := a.call(t, device, http.MethodGet, "/api/v1/account", nil); got.status != http.StatusUnauthorized {
				t.Fatalf("a request after the end at the provider: status %d", got.status)
			}
		},
		"running out": func(t *testing.T, _ *person, sid string) {
			a.sql(t, "update sessions set expires_at = now() - interval '1 second' where id = "+sessionOf, sid)
			a.workNow(t, worker.SessionCleanupArgs{})
			eventually(t, "the session cleaned up", func() bool {
				return a.count(t, "select count(*) from sessions where id = "+sessionOf, sid) == 0
			})
		},
	} {
		t.Run(way, func(t *testing.T) {
			sid := strings.ReplaceAll(way, " ", "-")
			// Alone in the call with the session that ends.
			laptop := a.device(t, mia, sid)
			in := a.joinCall(t, laptop, acme, general.Id, call.Id)
			end(t, laptop, sid)
			eventually(t, "mia out of the call", func() bool { return slices.Equal(a.livekit.In(name), []mediatest.Participant{adaIn}) })
			if code := a.report(t, mediatest.Left(name, in)); code != http.StatusOK {
				t.Fatalf("report of leaving: status %d", code)
			}
			if got := presentIDs(a.conversation(t, ada, acme, general.Id).Call); !slices.Equal(got, []uuid.UUID{adaMember}) {
				t.Errorf("present after the end of the session: %v", got)
			}

			// In it on another device by then: the end of the first session takes nobody out.
			before := len(a.livekit.Removed())
			laptop, phone := a.device(t, mia, sid+"-2"), a.device(t, mia, sid+"-phone")
			a.joinCall(t, laptop, acme, general.Id, call.Id)
			onPhone := a.joinCall(t, phone, acme, general.Id, call.Id)
			end(t, laptop, sid+"-2")
			a.leavesDone(t)
			if got := a.livekit.Removed(); len(got) != before {
				t.Errorf("the end of a session mia is no longer in the call with took out %v", got[before:])
			}
			if got := a.livekit.In(name); !slices.Equal(got, []mediatest.Participant{adaIn, onPhone}) {
				t.Errorf("in the room: %v", got)
			}
			// Until that session ends as well.
			signOut(t, phone)
			eventually(t, "mia out of the call on the phone", func() bool { return slices.Equal(a.livekit.In(name), []mediatest.Participant{adaIn}) })
			a.exit(t, name, onPhone)
		})
	}
	if slices.Contains(a.livekit.Removed(), name+" "+adaMember.String()) {
		t.Error("ada was taken out of the call as well")
	}

	// Whoever deletes their account leaves with all their sessions.
	a.joinCall(t, mia, acme, general.Id, call.Id)
	if got := a.call(t, mia, http.MethodPut, "/api/v1/account/deletion", object{"email": mia.email}); got.status != http.StatusNoContent {
		t.Fatalf("delete account: status %d, body %q", got.status, got.body)
	}
	eventually(t, "mia out of the call with the account", func() bool { return slices.Equal(a.livekit.In(name), []mediatest.Participant{adaIn}) })
	if n := a.count(t, "select count(*) from river.river_job where kind = 'call_leave' and args ->> 'memberId' = $1 and args ? 'joinId'", miaMember.String()); n == 0 {
		t.Error("the end of the sessions of the deleted account queued no removal")
	}

	// The end of the call forgets which sessions joined it.
	a.exit(t, name, adaIn)
	a.livekit.Finish(name)
	if code := a.report(t, mediatest.Finished(name)); code != http.StatusOK {
		t.Fatalf("report of the end: %d", code)
	}
	if n := a.count(t, "select count(*) from call_joins"); n != 0 {
		t.Errorf("%d sessions are noted with an ended call", n)
	}
}

// A new password ends the sessions it is to end: a change every other one, a reset all of them. Whoever is in a call
// with one of them is taken out; the session that changed the password stays in it. So is whoever signs in anew in the
// same browser, which replaces the session there.
func TestANewPasswordEndsTheCallsOfTheSessionsItEnds(t *testing.T) {
	t.Parallel()
	a := newBuiltInApp(t, everybody)
	a.startWorker(t)
	const address, first, second, third = "grace@example.com", "correct horse battery", "a new horse battery", "another horse battery"
	grace := &person{name: "grace", email: address, client: a.registered(t, address, first, 0)}
	a.sql(t, "update accounts set name = 'Grace' where email = $1", address)
	acme := a.space(t, grace, "acme")
	general := a.mainChannel(t, grace, acme)
	call := a.startCall(t, grace, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	signInAs := func(device *person, password string) {
		t.Helper()
		if got := a.postBefore(t, device.client, "/auth/sign-ins", map[string]string{"email": address, "password": password}); got.status != http.StatusOK {
			t.Fatalf("sign-in: status %d, body %q", got.status, got.body)
		}
	}
	signIn := func(password string) *person {
		t.Helper()
		device := &person{name: "grace", email: address, client: a.browser(t)}
		signInAs(device, password)
		return device
	}
	change := func(from, to string) {
		t.Helper()
		if got := a.call(t, grace, http.MethodPut, "/api/v1/account/password", object{"currentPassword": from, "newPassword": to}); got.status != http.StatusNoContent {
			t.Fatalf("password change: status %d, body %q", got.status, got.body)
		}
	}
	empty := func() bool { return len(a.livekit.In(name)) == 0 }

	other := signIn(first)
	a.joinCall(t, other, acme, general.Id, call.Id)
	signInAs(other, first)
	eventually(t, "out of the call after signing in anew in the same browser", empty)

	a.joinCall(t, other, acme, general.Id, call.Id)
	change(first, second)
	eventually(t, "the other device out of the call after the change", empty)

	// This device stays, though the other one had joined as well.
	a.joinCall(t, signIn(second), acme, general.Id, call.Id)
	here := a.joinCall(t, grace, acme, general.Id, call.Id)
	change(second, first)
	a.leavesDone(t)
	if got := a.livekit.In(name); !slices.Equal(got, []mediatest.Participant{here}) {
		t.Fatalf("in the room after a change on this device: %v", got)
	}

	if got := a.postBefore(t, a.browser(t), "/auth/password-resets", map[string]string{"email": address}); got.status != http.StatusAccepted {
		t.Fatalf("reset: status %d", got.status)
	}
	// The link of the registration, the notices of the two changes, the link of the reset.
	link := ""
	eventually(t, "the link to reset the password", func() bool {
		for _, message := range a.outbox.To(address) {
			if _, after, ok := strings.Cut(message.Body, "/reset-password#"); ok {
				link = strings.Fields(after)[0]
			}
		}
		return link != ""
	})
	if got := a.postBefore(t, a.browser(t), "/auth/passwords", map[string]string{"token": link, "password": third}); got.status != http.StatusOK {
		t.Fatalf("new password: status %d, body %q", got.status, got.body)
	}
	eventually(t, "out of the call after the reset", empty)
}

// Unlinking a provider ends the sessions signed in through it, and with them the calls joined with those.
func TestUnlinkingAProviderEndsTheCallsJoinedThroughIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	const password = "correct horse battery"
	if got := a.postBefore(t, a.browser(t), "/auth/password-resets", map[string]string{"email": ada.email}); got.status != http.StatusAccepted {
		t.Fatalf("forgot password: status %d", got.status)
	}
	if got := a.postBefore(t, a.browser(t), "/auth/passwords", map[string]string{"token": a.secretIn(t, ada.email, 1), "password": password}); got.status != http.StatusOK {
		t.Fatalf("the first password: status %d, body %q", got.status, got.body)
	}
	own := &person{name: ada.name, email: ada.email, client: a.browser(t), id: ada.id}
	if got := a.postBefore(t, own.client, "/auth/sign-ins", map[string]string{"email": ada.email, "password": password}); got.status != http.StatusOK {
		t.Fatalf("sign-in: status %d, body %q", got.status, got.body)
	}
	a.joinCall(t, a.device(t, ada, "laptop"), acme, general.Id, call.Id)
	if got := a.call(t, own, http.MethodDelete, "/api/v1/account/identities/"+testProvider, object{"password": password}); got.status != http.StatusNoContent {
		t.Fatalf("unlink: status %d, body %q", got.status, got.body)
	}
	eventually(t, "ada out of the call on the laptop", func() bool { return len(a.livekit.In(name)) == 0 })
}

// The token of a session that has ended opens the room for a moment still, and a removal may be lost: whoever is there
// with an ended session is taken out when they join and when worker compares the call with its room. Whoever joined
// through a pod of the previous release names no session and stays.
func TestAnEndedSessionJoinsNoCall(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	old := a.enter(t, name, acme.Membership.MemberId)
	present := func() []uuid.UUID { return presentIDs(a.conversation(t, ada, acme, general.Id).Call) }

	laptop := a.device(t, mia, "laptop")
	token := into[openapi.CallToken](t, a.callToken(t, laptop, acme, general.Id, call.Id), http.StatusOK).Token
	// Everybody in the call can read what the token says: it names the session to nobody but this server.
	raw, _ := json.Marshal(mediatest.Claims(token))
	var session uuid.UUID
	if err := a.database.Pool.QueryRow(context.Background(), "select id from sessions where keycloak_session_id = 'test:laptop'").Scan(&session); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), session.String()) {
		t.Errorf("the token names the session: %s", raw)
	}
	if got := a.call(t, laptop, http.MethodDelete, "/api/v1/session", nil); got.status != http.StatusNoContent {
		t.Fatalf("sign out: status %d", got.status)
	}
	a.leavesDone(t)
	_, late := a.livekit.JoinWith(t, token)
	if code := a.report(t, mediatest.Joined(name, late)); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	eventually(t, "mia out again after joining with the token of an ended session", func() bool {
		return slices.Equal(a.livekit.In(name), []mediatest.Participant{old})
	})
	if got := present(); slices.Contains(got, miaMember) {
		t.Errorf("mia counts as present: %v", got)
	}

	// Neither the report nor the end reaches anybody, as when a pod of the previous release ended the session: the
	// comparison takes mia out, and leaves ada, whose token names no session, where she is.
	desktop := a.device(t, mia, "desktop")
	a.joinCall(t, desktop, acme, general.Id, call.Id)
	a.sql(t, "delete from sessions where keycloak_session_id = 'test:desktop'")
	a.checkCallsNow(t)
	eventually(t, "mia out with the comparison", func() bool { return slices.Equal(a.livekit.In(name), []mediatest.Participant{old}) })
	a.callsChecked(t)
	if got := present(); !slices.Equal(got, []uuid.UUID{acme.Membership.MemberId}) {
		t.Errorf("present after the comparison: %v", got)
	}

	// A session that ran out joins nothing either.
	phone := a.device(t, mia, "phone")
	token = into[openapi.CallToken](t, a.callToken(t, phone, acme, general.Id, call.Id), http.StatusOK).Token
	a.sql(t, "update sessions set expires_at = now() - interval '1 second' where keycloak_session_id = 'test:phone'")
	_, late = a.livekit.JoinWith(t, token)
	if code := a.report(t, mediatest.Joined(name, late)); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	eventually(t, "mia out again after joining with the token of an expired session", func() bool {
		return slices.Equal(a.livekit.In(name), []mediatest.Participant{old})
	})
}

// A session that ends while its person is being handed a token takes them out all the same: the end waits for the
// token, and then knows of the join.
func TestASessionEndingWhileItJoinsACallTakesItOut(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	laptop := a.device(t, ada, "laptop")

	// Held right after the join is noted, before its transaction ends.
	ctx := context.Background()
	joining, err := a.database.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = joining.Rollback(ctx) }()
	pid := joining.Conn().PgConn().PID()
	if err := tenant.Enter(ctx, joining, acme.Id); err != nil {
		t.Fatal(err)
	}
	var session uuid.UUID
	if err := joining.QueryRow(ctx, "select id from sessions where keycloak_session_id = 'test:laptop'").Scan(&session); err != nil {
		t.Fatal(err)
	}
	join, err := dbgen.New(joining).NoteCallJoin(ctx, dbgen.NoteCallJoinParams{
		SpaceID: acme.Id, CallID: call.Id, MemberID: acme.Membership.MemberId, SessionID: session,
	})
	if err != nil {
		t.Fatal(err)
	}
	ended := a.requestAsync(laptop.client, http.MethodDelete, "/api/v1/session", a.writing(), "")
	eventually(t, "the end of the session waiting for the join", func() bool {
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	if err := joining.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := answered(t, "sign out", ended); got.status != http.StatusNoContent {
		t.Fatalf("sign out: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'call_leave' and args ->> 'joinId' = $1", join.String()); n != 1 {
		t.Errorf("%d removals queued for the join the end waited for, want 1", n)
	}
	// The other way round, the session is gone before the join is noted: no token.
	if err := pgx.BeginFunc(ctx, a.database.Pool, func(tx pgx.Tx) error {
		if err := tenant.Enter(ctx, tx, acme.Id); err != nil {
			return err
		}
		_, err := dbgen.New(tx).NoteCallJoin(ctx, dbgen.NoteCallJoinParams{
			SpaceID: acme.Id, CallID: call.Id, MemberID: acme.Membership.MemberId, SessionID: session,
		})
		return err
	}); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("noting a join of an ended session: %v", err)
	}
}

// A session belongs to no Space: its end takes the person out of the calls of all of them, and only of the calls joined
// with it.
func TestTheEndOfASessionReachesTheCallsOfEverySpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	laptop, phone := a.device(t, mia, "laptop"), a.device(t, mia, "phone")

	type joined struct {
		name  string
		stays mediatest.Participant
	}
	var left []joined
	for _, slug := range []string{"acme", "bolt"} {
		space := a.space(t, ada, slug)
		a.join(t, ada, space, mia, "member")
		general := a.mainChannel(t, ada, space)
		call := a.startCall(t, ada, space, general.Id)
		adaIn := a.joinCall(t, ada, space, general.Id, call.Id)
		a.joinCall(t, laptop, space, general.Id, call.Id)
		left = append(left, joined{name: room(space, general.Id, call.Id), stays: adaIn})
	}
	other := a.space(t, ada, "corp")
	a.join(t, ada, other, mia, "member")
	general := a.mainChannel(t, ada, other)
	call := a.startCall(t, ada, other, general.Id)
	onPhone := a.joinCall(t, phone, other, general.Id, call.Id)

	// The function passes over a session that has not ended, whoever asks.
	ctx := context.Background()
	rows, err := a.database.Pool.Query(ctx, "select id from sessions")
	if err != nil {
		t.Fatal(err)
	}
	live, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	if ended, err := dbgen.New(a.database.Pool).EndCallJoins(ctx, live); err != nil || len(ended) != 0 {
		t.Errorf("joins ended for sessions that go on: %v, %v", ended, err)
	}
	if n := a.count(t, "select count(*) from call_joins"); n != 5 {
		t.Errorf("%d joins noted, want 5", n)
	}

	if got := a.call(t, laptop, http.MethodDelete, "/api/v1/session", nil); got.status != http.StatusNoContent {
		t.Fatalf("sign out: status %d, body %q", got.status, got.body)
	}
	for _, in := range left {
		eventually(t, "mia out of "+in.name, func() bool {
			return slices.Equal(a.livekit.In(in.name), []mediatest.Participant{in.stays})
		})
	}
	a.leavesDone(t)
	if got := a.livekit.In(room(other, general.Id, call.Id)); !slices.Equal(got, []mediatest.Participant{onPhone}) {
		t.Errorf("in the call joined with the other session: %v", got)
	}
	if n := a.count(t, "select count(*) from call_joins"); n != 3 {
		t.Errorf("%d joins noted after the end of the session, want 3", n)
	}
}

// Somebody whose session ended joins with another one while a comparison is under way, after it has asked who is in the
// room: they stay in the call, and the conversation goes on showing them.
func TestAComparisonLeavesWhoHasJustJoinedWithAnotherSession(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	laptop, phone := a.device(t, mia, "laptop"), a.device(t, mia, "phone")
	a.joinCall(t, laptop, acme, general.Id, call.Id)
	token := into[openapi.CallToken](t, a.callToken(t, phone, acme, general.Id, call.Id), http.StatusOK).Token
	// The session is gone, and nobody has taken mia out of the call. One that has run out would do as well, but worker may
	// clean it up, and take her out, before the comparison asks.
	a.sql(t, "delete from sessions where keycloak_session_id = 'test:laptop'")

	// The call is held, so that the comparison asks the media server and then waits.
	ctx := context.Background()
	joining, err := a.database.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = joining.Rollback(ctx) }()
	pid := joining.Conn().PgConn().PID()
	if err := tenant.Enter(ctx, joining, acme.Id); err != nil {
		t.Fatal(err)
	}
	queries := dbgen.New(joining)
	if _, err := queries.LockCall(ctx, dbgen.LockCallParams{SpaceID: acme.Id, ID: call.Id}); err != nil {
		t.Fatal(err)
	}
	a.checkCallsNow(t)
	eventually(t, "the comparison waiting for the call", func() bool {
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	_, onPhone := a.livekit.JoinWith(t, token)
	if err := queries.JoinCall(ctx, dbgen.JoinCallParams{
		SpaceID: acme.Id, CallID: call.Id, MemberID: miaMember, Session: onPhone.Session, At: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := joining.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	a.callsChecked(t)
	if got := a.livekit.In(name); !slices.Equal(got, []mediatest.Participant{onPhone}) {
		t.Errorf("in the room: %v", got)
	}
	if got := presentIDs(a.conversation(t, ada, acme, general.Id).Call); !slices.Equal(got, []uuid.UUID{miaMember}) {
		t.Errorf("present after the comparison: %v", got)
	}
}

// Worker compares a running call with its room every minute: it notes who joined or left without a report, takes out
// who may not be there, and ends a call whose room is gone or that nobody joined.
func TestWorkerComparesACallWithItsRoom(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	lounge := a.channel(t, ada, acme, "lounge", nil)
	a.addTo(t, ada, acme, lounge.Id, miaMember)
	bobMember := a.join(t, ada, acme, bob, "member").Id

	call := a.startCall(t, ada, acme, lounge.Id)
	name := room(acme, lounge.Id, call.Id)
	// Neither report arrives. Nor one of somebody api never let in: a token of another key of a media server shared
	// with other applications.
	a.livekit.Join(name, miaMember.String())
	a.livekit.Join(name, bobMember.String())
	a.livekit.Join(name, "stranger")
	// The same ID in capitals is somebody else to the media server, not mia.
	shouting := strings.ToUpper(miaMember.String())
	a.livekit.Join(name, shouting)
	a.checkCallsNow(t)
	eventually(t, "mia noted as present", func() bool {
		return slices.Equal(presentIDs(a.conversation(t, ada, acme, lounge.Id).Call), []uuid.UUID{miaMember})
	})
	eventually(t, "bob taken out", func() bool { return slices.Contains(a.livekit.Removed(), name+" "+bobMember.String()) })
	eventually(t, "the stranger taken out", func() bool { return slices.Contains(a.livekit.Removed(), name+" stranger") })
	eventually(t, "the other spelling taken out", func() bool { return slices.Contains(a.livekit.Removed(), name+" "+shouting) })

	gone := func(what string) {
		t.Helper()
		eventually(t, what, func() bool {
			shown := a.conversation(t, ada, acme, lounge.Id).Call
			return shown != nil && shown.Id == call.Id && len(shown.Present) == 0
		})
	}
	// The media server restarts: the room is empty, and no report says so. The media server answers for it as for a
	// room everybody left. However long ago the last change was, the call notes the departure and waits for people
	// to join again.
	a.sql(t, "update calls set started_at = now() - interval '10 minutes' where id = $1", call.Id)
	a.sql(t, "update call_participants set changed_at = now() - interval '10 minutes' where call_id = $1", call.Id)
	a.livekit.Finish(name)
	a.checkCallsNow(t)
	gone("mia noted as gone")
	// She is back in time, without a report: the call runs on.
	a.livekit.Join(name, miaMember.String())
	a.checkCallsNow(t)
	eventually(t, "mia noted as back", func() bool {
		return slices.Equal(presentIDs(a.conversation(t, ada, acme, lounge.Id).Call), []uuid.UUID{miaMember})
	})
	// Then the room closes for good, and the report of its end is lost: once the room has had nobody in it for two
	// minutes since the departure, the call ends.
	a.livekit.Finish(name)
	a.checkCallsNow(t)
	gone("mia noted as gone again")
	a.sql(t, "update call_participants set changed_at = now() - interval '5 minutes' where call_id = $1", call.Id)
	a.checkCallsNow(t)
	eventually(t, "the call ended", func() bool { return a.conversation(t, ada, acme, lounge.Id).Call == nil })
	eventually(t, "the check of the ended call done", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'call_check' and state <> 'completed'") == 0
	})

	// A call nobody joined ends after a moment; before that it waits.
	waiting := a.startCall(t, mia, acme, lounge.Id)
	a.checkCallsNow(t)
	a.callsChecked(t)
	if shown := a.conversation(t, ada, acme, lounge.Id).Call; shown == nil || shown.Id != waiting.Id {
		t.Fatalf("the new call ended at once: %+v", shown)
	}
	a.sql(t, "update calls set started_at = now() - interval '5 minutes' where id = $1", waiting.Id)
	a.checkCallsNow(t)
	eventually(t, "the call nobody joined ended", func() bool { return a.conversation(t, ada, acme, lounge.Id).Call == nil })
	history := a.history(t, ada, acme, lounge.Id, "")
	if entry := history[len(history)-1]; entry.Call == nil || entry.Call.EndedAt == nil || entry.Call.People != 0 {
		t.Errorf("the entry of the call nobody joined: %+v", entry.Call)
	}
}

// A channel archived or a Space deleted while its call runs loses everybody with the next comparison; the call ends
// once they are out of its room, not before.
func TestACallEndsWhenItsPlaceGoes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	lounge := a.channel(t, ada, acme, "lounge", nil)
	a.addTo(t, ada, acme, lounge.Id, miaMember)
	general := a.mainChannel(t, ada, acme)
	ended := func(call uuid.UUID) func() bool {
		return func() bool {
			return a.count(t, "select count(*) from calls where id = $1 and ended_at is not null", call) == 1
		}
	}
	removed := func(room string) func() bool {
		return func() bool { return slices.Contains(a.livekit.Removed(), room+" "+miaMember.String()) }
	}
	// goes runs a check that takes mia out, and once nothing has changed for long enough, one that ends the call.
	goes := func(what string, call uuid.UUID, room string) {
		t.Helper()
		a.checkCallsNow(t)
		eventually(t, "mia out of the call when "+what, removed(room))
		a.callsChecked(t)
		if ended(call)() {
			t.Fatalf("the call ended when %s before it took mia out", what)
		}
		a.sql(t, "update calls set started_at = now() - interval '10 minutes' where id = $1", call)
		a.sql(t, "update call_participants set changed_at = now() - interval '5 minutes' where call_id = $1", call)
		a.checkCallsNow(t)
		eventually(t, "the call ended when "+what, ended(call))
	}

	inLounge := a.startCall(t, ada, acme, lounge.Id)
	loungeRoom := room(acme, lounge.Id, inLounge.Id)
	a.enter(t, loungeRoom, miaMember)
	if got := a.patchChannel(t, ada, acme, a.conversation(t, ada, acme, lounge.Id), object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	goes("the channel was archived", inLounge.Id, loungeRoom)

	inGeneral := a.startCall(t, ada, acme, general.Id)
	generalRoom := room(acme, general.Id, inGeneral.Id)
	a.enter(t, generalRoom, miaMember)
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete space: status %d, body %q", got.status, got.body)
	}
	goes("the space was deleted", inGeneral.Id, generalRoom)
}

// A private channel goes with its last member, and its call with it: whether they leave the channel or the whole space.
func TestACallEndsWithTheLastMemberOfItsChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	den, attic := a.channel(t, mia, acme, "den", object{"private": true}), a.channel(t, mia, acme, "attic", object{"private": true})
	inDen, inAttic := a.startCall(t, mia, acme, den.Id), a.startCall(t, mia, acme, attic.Id)
	running := func() int {
		return a.count(t, "select count(*) from calls where id = any($1) and ended_at is null", []uuid.UUID{inDen.Id, inAttic.Id})
	}

	if got := a.call(t, mia, http.MethodDelete, conversationPath(acme, den.Id, "/members/", miaMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave the channel: status %d, body %q", got.status, got.body)
	}
	if n := running(); n != 1 {
		t.Errorf("%d calls run after mia left one of the channels, want the other's", n)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, miaMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove mia: status %d, body %q", got.status, got.body)
	}
	if n := running(); n != 0 {
		t.Errorf("%d calls run after mia left the space, want none", n)
	}
}

// A channel deleted while its call runs ends the call at once and closes its room: the purge of the channel takes the
// call along within seconds, before any comparison. Whoever joins the room later with an old token closes it again.
func TestACallEndsWhenItsChannelIsDeleted(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	lounge := a.channel(t, ada, acme, "lounge", nil)
	a.addTo(t, ada, acme, lounge.Id, miaMember)
	call := a.startCall(t, ada, acme, lounge.Id)
	name := room(acme, lounge.Id, call.Id)
	a.enter(t, name, acme.Membership.MemberId)
	a.enter(t, name, miaMember)

	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, lounge.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	// Without a worker yet, nothing has purged the channel.
	if a.count(t, "select count(*) from calls where id = $1 and ended_at is not null", call.Id) != 1 {
		t.Error("the call runs on in the deleted channel")
	}
	// Mia joins with a token from before, while the call is still there. The purge may come before the job that takes
	// her out: here it does, and that job closes the room as well.
	late := a.livekit.Join(name, miaMember.String())
	if code := a.report(t, mediatest.Joined(name, late)); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	a.sql(t, "delete from calls where id = $1", call.Id)
	a.startWorker(t)
	eventually(t, "the room closed after the deletion and after the late join", func() bool {
		return slices.Equal(a.livekit.Closed(), []string{name, name})
	})
	if in := a.livekit.In(name); len(in) != 0 {
		t.Errorf("still in the room: %v", in)
	}
	eventually(t, "the channel purged", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", lounge.Id) == 0
	})

	// Somebody whose token still holds opens the room anew once the call is gone: the report of that closes it again.
	if code := a.report(t, mediatest.Joined(name, a.livekit.Join(name, miaMember.String()))); code != http.StatusOK {
		t.Fatalf("report of joining: status %d", code)
	}
	eventually(t, "the room closed again", func() bool { return len(a.livekit.Closed()) == 3 })
	if in := a.livekit.In(name); len(in) != 0 {
		t.Errorf("still in the room: %v", in)
	}
}

// A call in a direct message rings: the other person is notified, and the notification offers to join while the call
// runs.
func TestACallInADirectMessageRings(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{miaMember}}), http.StatusCreated)
	call := a.startCall(t, ada, acme, direct.Id)
	eventually(t, "mia told of the call", func() bool { return a.heardOf(t, mia)[call.MessageId] == openapi.NotificationKindDirect })
	note := into[openapi.Notification](t, a.call(t, mia, http.MethodGet, notificationPath(acme, call.MessageId), nil), http.StatusOK)
	if note.CallId == nil || *note.CallId != call.Id || note.CallStartedWith == nil || *note.CallStartedWith != openapi.Voice || note.Body == "" {
		t.Errorf("the notification: %+v", note)
	}
	name := room(acme, direct.Id, call.Id)
	a.livekit.Finish(name)
	if code := a.report(t, mediatest.Finished(name)); code != http.StatusOK {
		t.Fatalf("report: %d", code)
	}
	note = into[openapi.Notification](t, a.call(t, mia, http.MethodGet, notificationPath(acme, call.MessageId), nil), http.StatusOK)
	if note.CallId != nil {
		t.Errorf("the notification of an ended call offers to join: %+v", note)
	}
}

// A call that begins with a screen says so wherever it shows, and stays what it began with.
func TestACallBeginsWithAScreen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	globex := a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	began := func(what string, call *openapi.Call, want openapi.CallStart) {
		t.Helper()
		if call == nil || call.StartedWith == nil || *call.StartedWith != want {
			t.Errorf("%s: %+v, want a call that began with %q", what, call, want)
		}
	}
	path := conversationPath(acme, general.Id, "/calls")

	for name, body := range map[string]object{"an unknown value": {"startedWith": "hologram"}, "an empty one": {"startedWith": ""}} {
		got := a.call(t, ada, http.MethodPost, path, body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !strings.Contains(string(got.body), "startedWith") {
			t.Errorf("start with %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if call := a.conversation(t, ada, acme, general.Id).Call; call != nil {
		t.Fatalf("a refused start began the call %+v", call)
	}
	// Nobody of another Space starts one here, whatever it begins with.
	for _, space := range []openapi.Space{acme, globex} {
		if got := a.call(t, eve, http.MethodPost, conversationPath(space, general.Id, "/calls"), object{"startedWith": "screen"}); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("start from another space: status %d, body %q", got.status, got.body)
		}
	}

	call := into[openapi.Call](t, a.call(t, ada, http.MethodPost, path, object{"startedWith": "screen"}), http.StatusCreated)
	began("the answer", &call, openapi.Screen)
	began("the conversation", a.conversation(t, mia, acme, general.Id).Call, openapi.Screen)
	history := a.history(t, mia, acme, general.Id, "")
	began("its entry", history[len(history)-1].Call, openapi.Screen)
	// Whoever starts another one while it runs joins it: with a body, with none, and with an empty one.
	for _, body := range []object{{"startedWith": "voice"}, nil, {}} {
		again := into[openapi.Call](t, a.call(t, mia, http.MethodPost, path, body), http.StatusOK)
		if again.Id != call.Id {
			t.Errorf("a start with %v began another call", body)
		}
		began("the running call", &again, openapi.Screen)
	}

	name := room(acme, general.Id, call.Id)
	in := a.enter(t, name, acme.Membership.MemberId)
	a.exit(t, name, in)
	a.livekit.Finish(name)
	if code := a.report(t, mediatest.Finished(name)); code != http.StatusOK {
		t.Fatalf("report: %d", code)
	}
	history = a.history(t, mia, acme, general.Id, "")
	began("its entry after the end", history[len(history)-1].Call, openapi.Screen)

	// What answers it says so too, for its mark in the history.
	if root := a.replyToo(t, mia, acme, general.Id, call.MessageId, "thanks").ConversationPlace.Root; root.CallStartedWith == nil || *root.CallStartedWith != openapi.Screen {
		t.Errorf("an answer names the entry as %+v, want a call that began with a screen", root)
	}

	// The next one is an ordinary call, and a screen does not change that.
	next := a.startCall(t, mia, acme, general.Id)
	began("a start without a body", &next, openapi.Voice)
	again := into[openapi.Call](t, a.call(t, ada, http.MethodPost, path, object{"startedWith": "screen"}), http.StatusOK)
	began("the running call", &again, openapi.Voice)
}

// Somebody's screen notifies like a message, in the language of whoever is told, and says how to join it.
func TestTheNotificationOfAScreenSaysWhatItIs(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member").Id
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{miaMember}}), http.StatusCreated)
	call := into[openapi.Call](t, a.call(t, ada, http.MethodPost, conversationPath(acme, direct.Id, "/calls"), object{"startedWith": "screen"}), http.StatusCreated)
	eventually(t, "mia told of the screen", func() bool { return a.heardOf(t, mia)[call.MessageId] == openapi.NotificationKindDirect })
	read := func(language string) openapi.Notification {
		t.Helper()
		account := into[openapi.Account](t, a.call(t, mia, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
		into[openapi.Account](t, a.call(t, mia, http.MethodPatch, "/api/v1/account", object{"locale": language}, ifMatch(account.Etag)), http.StatusOK)
		return into[openapi.Notification](t, a.call(t, mia, http.MethodGet, notificationPath(acme, call.MessageId), nil), http.StatusOK)
	}
	for language, want := range map[string]string{"en": "Is sharing their screen", "de": "Teilt den Bildschirm"} {
		note := read(language)
		if note.Body != want || note.CallId == nil || *note.CallId != call.Id || note.CallStartedWith == nil || *note.CallStartedWith != openapi.Screen {
			t.Errorf("the notification in %s: %+v", language, note)
		}
	}
	name := room(acme, direct.Id, call.Id)
	a.livekit.Finish(name)
	if code := a.report(t, mediatest.Finished(name)); code != http.StatusOK {
		t.Fatalf("report: %d", code)
	}
	if note := read("en"); note.CallId != nil || note.CallStartedWith != nil || note.Body != "Screen sharing ended" {
		t.Errorf("the notification of an ended screen: %+v", note)
	}
}

// What claims to come from the media server counts only with its signature; a room of no call changes nothing.
func TestReportsOfTheMediaServerAreSigned(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	call := a.startCall(t, ada, acme, general.Id)
	name := room(acme, general.Id, call.Id)
	p := mediatest.Participant{Identity: acme.Membership.MemberId.String(), Session: "PA_forged"}
	joined := mediatest.Joined(name, p)
	forged := joined
	forged.Authorization = mediatest.Sign(map[string]any{"iss": mediatest.Key, "exp": time.Now().Add(time.Minute).Unix(), "sha256": "AAAA"})
	if code := a.report(t, forged); code != http.StatusUnauthorized {
		t.Errorf("a report with a wrong hash: status %d", code)
	}
	unsigned := joined
	unsigned.Authorization = ""
	if code := a.report(t, unsigned); code != http.StatusUnauthorized {
		t.Errorf("an unsigned report: status %d", code)
	}
	if got := presentIDs(a.conversation(t, ada, acme, general.Id).Call); len(got) != 0 {
		t.Errorf("forged reports put %v into the call", got)
	}
	for _, other := range []string{"elsewhere", uuid.NewString() + "." + general.Id.String() + "." + call.Id.String()} {
		if code := a.report(t, mediatest.Joined(other, p)); code != http.StatusOK {
			t.Errorf("a report about room %q: status %d", other, code)
		}
	}
	if code := a.report(t, joined); code != http.StatusOK {
		t.Fatalf("the signed report: status %d", code)
	}
	if got := presentIDs(a.conversation(t, ada, acme, general.Id).Call); !slices.Equal(got, []uuid.UUID{acme.Membership.MemberId}) {
		t.Errorf("present: %v", got)
	}
}
