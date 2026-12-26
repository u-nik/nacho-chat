//go:build integration

package api_test

import (
	"image/color"
	"net/http"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// activityOf returns a page of what concerned who in the space.
func (a *app) activityOf(t *testing.T, who *person, space openapi.Space, query string) openapi.ActivityList {
	t.Helper()
	return into[openapi.ActivityList](t, a.call(t, who, http.MethodGet, spacePath(space, "/activity")+query, nil), http.StatusOK)
}

// activityCounter returns the unread mentions the counter of who shows.
func (a *app) activityCounter(t *testing.T, who *person, space openapi.Space) int64 {
	t.Helper()
	return into[openapi.ActivityUnread](t, a.call(t, who, http.MethodGet, spacePath(space, "/activity/unread"), nil), http.StatusOK).MentionCount
}

func activityMessages(list openapi.ActivityList) []uuid.UUID {
	ids := []uuid.UUID{}
	for _, entry := range list.Items {
		ids = append(ids, entry.Message.Id)
	}
	return ids
}

// What concerns a member comes from two places: the worker notifies them of messages, the reactions are read where they
// are. Another member and another space have nothing of it (docs/specification.md 3.14).
func TestTheActivityIsOnesOwnInOneSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	bobMember := a.join(t, ada, acme, bob, "member")
	bobElsewhere := a.join(t, ada, globex, bob, "member")
	a.startWorker(t)
	general, lobby := a.mainChannel(t, ada, acme), a.mainChannel(t, ada, globex)
	mine := a.say(t, bob, acme, general.Id, "mine")
	mention := a.say(t, ada, acme, general.Id, "hello <@"+bobMember.Id.String()+">")
	there := a.say(t, ada, globex, lobby.Id, "hello <@"+bobElsewhere.Id.String()+">")
	a.told(t)
	into[openapi.Message](t, a.call(t, ada, http.MethodPut, reactionPath(acme, general.Id, mine.Id, "👍"), nil), http.StatusOK)

	list := a.activityOf(t, bob, acme, "")
	if got := activityMessages(list); !slices.Equal(got, []uuid.UUID{mine.Id, mention.Id}) || list.NextCursor != nil || list.VisitedAt != nil {
		t.Fatalf("bob's activity = %+v", list)
	}
	reaction, note := list.Items[0], list.Items[1]
	if reaction.Kind != openapi.ActivityReaction || reaction.Unread || reaction.Reactions == nil || reaction.Reactions.MemberCount != 1 ||
		len(reaction.Reactions.Members) != 1 || reaction.Reactions.Members[0].Id != acme.Membership.MemberId || !slices.Equal(reaction.Reactions.Emoji, []string{"👍"}) {
		t.Errorf("the reaction = %+v", reaction)
	}
	if note.Kind != openapi.ActivityMention || !note.Unread || note.Reactions != nil || note.Message.Body != mention.Body {
		t.Errorf("the mention = %+v", note)
	}
	// Nobody is notified about a reaction: neither the list of notifications nor the counter knows it.
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{mention.Id: openapi.NotificationKindMention, there.Id: openapi.NotificationKindMention})
	if got := a.activityCounter(t, bob, acme); got != 1 {
		t.Errorf("the counter says %d, want 1", got)
	}
	if got := activityMessages(a.activityOf(t, bob, globex, "")); !slices.Equal(got, []uuid.UUID{there.Id}) {
		t.Errorf("in the other space: %v", got)
	}
	if got := a.activityOf(t, ada, acme, "").Items; len(got) != 0 {
		t.Errorf("ada, whom nobody named, has %+v", got)
	}

	for query, want := range map[string][]uuid.UUID{
		"?kind=mention":               {mention.Id},
		"?kind=reaction":              {mine.Id},
		"?kind=thread&kind=direct":    {},
		"?unread=true":                {mention.Id},
		"?unread=true&kind=reaction":  {},
		"?unread=false&kind=reaction": {mine.Id},
	} {
		if got := activityMessages(a.activityOf(t, bob, acme, query)); !slices.Equal(got, want) {
			t.Errorf("%s = %v, want %v", query, got, want)
		}
	}
	page := a.activityOf(t, bob, acme, "?limit=1")
	if !slices.Equal(activityMessages(page), []uuid.UUID{mine.Id}) || page.NextCursor == nil {
		t.Fatalf("the first page = %+v", page)
	}
	if rest := a.activityOf(t, bob, acme, "?limit=1&cursor="+url.QueryEscape(*page.NextCursor)); !slices.Equal(activityMessages(rest), []uuid.UUID{mention.Id}) || rest.NextCursor != nil {
		t.Errorf("the second page = %+v", rest)
	}
	for _, query := range []string{"?kind=reminder", "?kind=nothing", "?unread=maybe", "?limit=0", "?cursor=nonsense"} {
		if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/activity")+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", query, got.status, got.body)
		}
	}

	// The visit holds on all devices of the member, in this space alone.
	at := reaction.At
	kept := into[openapi.ActivityVisit](t, a.call(t, bob, http.MethodPut, spacePath(acme, "/activity/visit"), object{"visitedAt": at}), http.StatusOK)
	if got := a.activityOf(t, bob, acme, "").VisitedAt; !kept.VisitedAt.Equal(at) || got == nil || !got.Equal(at) {
		t.Errorf("visited at %v, the list says %v, want %v", kept.VisitedAt, got, at)
	}
	if got := a.activityOf(t, bob, globex, "").VisitedAt; got != nil {
		t.Errorf("the visit applies in the other space: %v", got)
	}
	if got := a.call(t, bob, http.MethodPut, spacePath(acme, "/activity/visit"), object{"visitedAt": "soon"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a visit without a time: status %d, body %q", got.status, got.body)
	}
	// Whoever does not belong to the space finds none.
	for path, method := range map[string]string{"/activity": http.MethodGet, "/activity/unread": http.MethodGet, "/activity/visit": http.MethodPut} {
		var body any
		if method == http.MethodPut {
			body = object{"visitedAt": time.Now()}
		}
		if got := a.call(t, eve, method, spacePath(acme, path), body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s of a stranger: status %d, body %q", path, got.status, got.body)
		}
	}
}

// A guest reads of their activity what the history would show them: whoever reacted is named, but without a picture if
// the guest does not see them.
func TestAGuestSeesInTheActivityWhatTheHistoryShows(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, gil := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	project := a.channel(t, ada, acme, "project", nil)
	a.joinChannel(t, ada, acme, project.Id, bobMember.Id)
	a.guest(t, ada, acme, gil, project.Id)
	for _, who := range []*person{ada, bob} {
		if got := a.setPicture(t, who, "/api/v1/account/avatar", asPNG(t, plain(32, 32, color.NRGBA{B: 200, A: 255}))); got.status != http.StatusOK {
			t.Fatalf("picture of %s: status %d, body %q", who.name, got.status, got.body)
		}
	}
	mine := a.say(t, gil, acme, project.Id, "a guest's idea")
	for _, who := range []*person{ada, bob} {
		into[openapi.Message](t, a.call(t, who, http.MethodPut, reactionPath(acme, project.Id, mine.Id, "👍"), nil), http.StatusOK)
	}
	pictures := func() map[string]bool {
		t.Helper()
		list := a.activityOf(t, gil, acme, "")
		if len(list.Items) != 1 || list.Items[0].Reactions == nil || list.Items[0].Reactions.MemberCount != 2 {
			t.Fatalf("gil's activity = %+v", list)
		}
		shown := map[string]bool{}
		for _, member := range list.Items[0].Reactions.Members {
			shown[member.Name] = member.AvatarUrl != nil
		}
		return shown
	}
	if got := pictures(); !got["Ada"] || !got["Bob"] {
		t.Errorf("of the members of the channel, gil sees the pictures %v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, project.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("take bob out: status %d, body %q", got.status, got.body)
	}
	got := pictures()
	if picture, named := got["Bob"]; !got["Ada"] || !named || picture {
		t.Errorf("after bob left, gil sees the pictures %v", got)
	}
}

// Reactions from before the author of their message was kept, and those a pod of the release before stores during a
// rollout, come into the activity with the next run of the job reaction_keys (docs/specification.md 5.9). It leaves
// those alone that are too old to be listed.
func TestReactionsWithoutAnAuthorComeIntoTheActivity(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	recent, old, keyed := a.say(t, ada, acme, general.Id, "recent"), a.say(t, ada, acme, general.Id, "old"), a.say(t, ada, acme, general.Id, "keyed")
	insert := func(message uuid.UUID, key any, ago string) {
		t.Helper()
		a.sql(t, `insert into reactions (space_id, message_id, emoji, emoji_key, member_id, created_at)
			values ($1, $2, '👍', $3, $4, now() - $5::interval)`, acme.Id, message, key, bobMember.Id, ago)
	}
	insert(recent.Id, nil, "2 days")
	insert(keyed.Id, "👍", "3 days")
	insert(old.Id, "👍", "31 days")
	if got := a.activityOf(t, ada, acme, "").Items; len(got) != 0 {
		t.Errorf("before the job: %+v", got)
	}
	a.startWorker(t)
	eventually(t, "the reactions in the activity", func() bool { return len(a.activityOf(t, ada, acme, "").Items) == 2 })
	if got := activityMessages(a.activityOf(t, ada, acme, "")); !slices.Equal(got, []uuid.UUID{recent.Id, keyed.Id}) {
		t.Errorf("after the job: %v, want %v", got, []uuid.UUID{recent.Id, keyed.Id})
	}
	if n := a.count(t, "select count(*) from reactions where message_author_id is null and message_id = $1", old.Id); n != 1 {
		t.Errorf("the job wrote an author into %d reactions that are too old", 1-n)
	}
	// Nothing is left that would bring the job back into the space.
	if n := a.count(t, "select count(*) from nacho_spaces_with_unkeyed_reactions(10)"); n != 0 {
		t.Errorf("%d spaces still wait for the job", n)
	}
}
