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

// The routes of drafts and the event that tells the other devices. What becomes of a draft has its tests in
// internal/chat.

func draftPath(space openapi.Space, conversation uuid.UUID) string {
	return conversationPath(space, conversation, "/draft")
}

func threadDraftPath(space openapi.Space, conversation, root uuid.UUID) string {
	return conversationPath(space, conversation, "/messages/"+root.String()+"/draft")
}

func draftOf(text string) object {
	return object{"text": text, "mentions": []object{}, "fileCount": 0}
}

// begin saves what who has begun to write in a conversation, beginReply in a thread.
func (a *app) begin(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string) openapi.Draft {
	t.Helper()
	return into[openapi.Draft](t, a.call(t, who, http.MethodPut, draftPath(space, conversation), draftOf(text)), http.StatusOK)
}

func (a *app) beginReply(t *testing.T, who *person, space openapi.Space, conversation, root uuid.UUID, text string) openapi.Draft {
	t.Helper()
	return into[openapi.Draft](t, a.call(t, who, http.MethodPut, threadDraftPath(space, conversation, root), draftOf(text)), http.StatusOK)
}

func (a *app) draftsOf(t *testing.T, who *person, space openapi.Space) []openapi.Draft {
	t.Helper()
	return into[openapi.DraftList](t, a.call(t, who, http.MethodGet, spacePath(space, "/drafts?limit=100"), nil), http.StatusOK).Items
}

func TestADraftReachesTheOtherDevicesOfItsAuthorAndNobodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cem := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cem")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cem, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "lunch?")
	l := a.startRealtime(t)
	adaTab, bobLaptop, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)
	// told is what both devices of Bob hear: the place and the version, never the text.
	told := func(place *uuid.UUID, version *uuid.UUID) {
		t.Helper()
		for _, device := range []*tab{bobLaptop, bobPhone} {
			got := device.hears(t, "drafts.changed")[0]
			if got.SpaceID != acme.Id || got.ConversationID != general.Id || !sameID(got.ThreadRootID, place) || !sameID(got.Version, version) || got.Text != nil {
				t.Errorf("heard %+v, want the draft of thread %v in version %v", got, place, version)
			}
		}
	}

	request := object{
		"text": "hello @Ada", "fileCount": 1, "ageMs": 1500,
		"mentions": []object{{"kind": "member", "id": bobMember.Id, "name": "Ada", "at": 6}},
	}
	draft := into[openapi.Draft](t, a.call(t, bob, http.MethodPut, draftPath(acme, general.Id), request), http.StatusOK)
	if draft.Text != "hello @Ada" || draft.FileCount != 1 || draft.ConversationId != general.Id || draft.ThreadRootId != nil ||
		len(draft.Mentions) != 1 || draft.Mentions[0].At != 6 || draft.Mentions[0].Id != bobMember.Id {
		t.Errorf("draft = %+v", draft)
	}
	told(nil, &draft.Version)
	below := a.beginReply(t, bob, acme, general.Id, root.Id, "yes")
	told(&root.Id, &below.Version)
	// The same again is no news.
	a.call(t, bob, http.MethodPut, draftPath(acme, general.Id), request)
	l.quiet(t, adaTab, bobLaptop, bobPhone)

	if got := a.draftsOf(t, bob, acme); len(got) != 2 || got[0].Version != draft.Version || got[1].Version != below.Version {
		t.Errorf("the drafts of Bob = %+v", got)
	}
	// Ada owns the space, Cem is a member like Bob. Nothing tells them that there is a draft: the list is empty, and
	// deleting finds none.
	for role, other := range map[string]*person{"an owner": ada, "another member": cem} {
		if got := a.draftsOf(t, other, acme); len(got) != 0 {
			t.Errorf("%s lists %+v", role, got)
		}
		for name, path := range map[string]string{"in the channel": draftPath(acme, general.Id), "in the thread": threadDraftPath(acme, general.Id, root.Id)} {
			if got := a.call(t, other, http.MethodDelete, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s deletes %s: status %d, body %q", role, name, got.status, got.body)
			}
		}
	}

	// A later change of another device stays where the request comes from an earlier one, and is the answer.
	late := into[openapi.Draft](t, a.call(t, bob, http.MethodDelete, draftPath(acme, general.Id)+"?ageMs=3600000", nil), http.StatusOK)
	if late.Version != draft.Version {
		t.Errorf("deleting too late answers %+v", late)
	}
	l.quiet(t, bobLaptop, bobPhone)
	if got := a.call(t, bob, http.MethodDelete, draftPath(acme, general.Id)+"?ageMs=3600000&replaces="+draft.Version.String(), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	told(nil, nil)
	if got := a.call(t, bob, http.MethodDelete, draftPath(acme, general.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("deleting it again: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, threadDraftPath(acme, general.Id, root.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete in the thread: status %d, body %q", got.status, got.body)
	}
	told(&root.Id, nil)
	l.quiet(t, adaTab, bobLaptop, bobPhone)
}

// Sending tells the other devices that the draft is gone. A command that says something where it was run sends it as
// well; one that says something elsewhere does not.
func TestSendingTakesTheDraftAlongOnEveryDevice(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "lunch?")
	doomed := a.channel(t, ada, acme, "doomed", nil)
	l := a.startRealtime(t)
	phone := l.open(t, ada)
	gone := func(when string, conversation uuid.UUID, place *uuid.UUID) {
		t.Helper()
		if got := phone.awaits(t, "drafts.changed"); got.Version != nil || got.ConversationID != conversation || !sameID(got.ThreadRootID, place) {
			t.Errorf("%s: heard %+v", when, got)
		}
	}
	run := func(text string, conversation uuid.UUID, place *uuid.UUID) openapi.CommandResult {
		t.Helper()
		request := object{"clientId": uuid.NewString(), "text": text}
		if place != nil {
			request["threadRootId"] = place
		}
		return into[openapi.CommandResult](t, a.call(t, ada, http.MethodPost, conversationPath(acme, conversation, "/commands"), request), http.StatusOK)
	}
	keeps := func(when string, texts ...string) {
		t.Helper()
		got := []string{}
		for _, draft := range a.draftsOf(t, ada, acme) {
			got = append(got, draft.Text)
		}
		if !slices.Equal(got, texts) {
			t.Errorf("%s the drafts are %q, want %q; the client deletes what it ran", when, got, texts)
		}
	}

	a.begin(t, ada, acme, general.Id, "hello")
	phone.awaits(t, "drafts.changed")
	a.say(t, ada, acme, general.Id, "hello")
	gone("after a message", general.Id, nil)

	a.beginReply(t, ada, acme, general.Id, root.Id, "/me nods")
	phone.awaits(t, "drafts.changed")
	run("/me nods", general.Id, &root.Id)
	gone("after /me in a thread", general.Id, &root.Id)

	dm := "/dm <@" + bobMember.Id.String() + "> hi"
	a.begin(t, ada, acme, general.Id, "/dm @Bob hi")
	direct := *run(dm, general.Id, nil).ConversationId
	keeps("after /dm", "/dm @Bob hi")
	// In a thread of that very direct message, it says something outside of the thread.
	hers := a.say(t, bob, acme, direct, "hers?")
	a.begin(t, ada, acme, direct, "by the way")
	a.beginReply(t, ada, acme, direct, hers.Id, "/dm @Bob hi")
	run(dm, direct, &hers.Id)
	keeps("after /dm in a thread there", "/dm @Bob hi", "by the way", "/dm @Bob hi")
	run(dm, direct, nil)
	keeps("after /dm where it says it", "/dm @Bob hi", "/dm @Bob hi")
	// What a command of the space answers in the channel is said by its bot, not by her.
	system := a.commandReceiver(t, answers(`{"responseType":"in_channel","text":"Deployed"}`))
	a.customCommand(t, ada, acme, object{"name": "deploy", "url": system.url, "botId": a.bot(t, ada, acme, "Deployer").Id})
	if said := run("/deploy", general.Id, nil).Message; said == nil || said.Author.Id == acme.Membership.MemberId {
		t.Errorf("/deploy answers %+v", said)
	}
	keeps("after a command of the space", "/dm @Bob hi", "/dm @Bob hi")

	begun := a.begin(t, ada, acme, doomed.Id, "goes with the channel")
	for {
		if got := phone.awaits(t, "drafts.changed"); sameID(got.Version, &begun.Version) {
			break
		}
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	gone("after deleting the channel", doomed.Id, nil)
}

func TestTheAccessRequestContainsTheDraftsAndTheExportOfTheSpaceDoesNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, ada, acme, general.Id, "lunch?")
	a.call(t, bob, http.MethodPut, draftPath(acme, general.Id), object{"text": "half a sentence", "mentions": []object{}, "fileCount": 2})
	a.beginReply(t, bob, acme, general.Id, root.Id, "yes, but")
	a.begin(t, ada, acme, general.Id, "not Bob's")

	export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 || export.Spaces[0].Drafts == nil {
		t.Fatalf("export = %+v", export.Spaces)
	}
	got := *export.Spaces[0].Drafts
	if len(got) != 2 || got[0].Text != "half a sentence" || got[0].FilesOnDevice != 2 || got[0].ConversationId != general.Id || got[0].ThreadRootId != nil ||
		got[1].Text != "yes, but" || !sameID(got[1].ThreadRootId, &root.Id) || got[1].ChangedAt.IsZero() {
		t.Errorf("drafts in the export = %+v", got)
	}

	space := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil)
	if space.status != http.StatusOK || strings.Contains(string(space.body), "half a sentence") || strings.Contains(string(space.body), "not Bob's") {
		t.Errorf("the export of the space: status %d, or it holds a draft", space.status)
	}
}

func sameID(got, want *uuid.UUID) bool {
	if got == nil || want == nil {
		return got == want
	}
	return *got == *want
}
