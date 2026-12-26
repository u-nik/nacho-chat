//go:build integration

package api_test

import (
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func privateChannelPath(space openapi.Space, conversation uuid.UUID) string {
	return spacePath(space, "/private-channels/", conversation.String())
}

// privateChannels reads every page of the private channels an owner does not belong to, one at a time.
func (a *app) privateChannels(t *testing.T, who *person, space openapi.Space) []openapi.PrivateChannel {
	t.Helper()
	var all []openapi.PrivateChannel
	path := spacePath(space, "/private-channels?limit=1")
	for range 20 {
		list := into[openapi.PrivateChannelList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK)
		all = append(all, list.Items...)
		if list.NextCursor == nil {
			return all
		}
		path = spacePath(space, "/private-channels?limit=1&cursor=", *list.NextCursor)
	}
	t.Fatal("the list of private channels does not end")
	return nil
}

func privateChannelNames(channels []openapi.PrivateChannel) []string {
	names := make([]string, 0, len(channels))
	for _, channel := range channels {
		names = append(names, channel.Name)
	}
	return names
}

func (a *app) setStatus(t *testing.T, who *person, space openapi.Space, member uuid.UUID, status string) {
	t.Helper()
	if got := a.call(t, who, http.MethodPatch, memberPath(space, member), object{"status": status}); got.status != http.StatusOK {
		t.Fatalf("set status %s: status %d, body %q", status, got.status, got.body)
	}
}

// docs/specification.md 3.5: owners see the private channels they do not belong to, with what it takes to
// judge them and nothing of what was said there; admins and members do not see them at all.
func TestOwnersListThePrivateChannelsTheyDoNotBelongTo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	danMember := a.join(t, ada, acme, dan, "member")

	hideout := a.channel(t, bob, acme, "hideout", object{"private": true, "topic": "plans", "description": "only for us"})
	a.joinChannel(t, bob, acme, hideout.Id, danMember.Id)
	a.say(t, bob, acme, hideout.Id, "first")
	newest := a.say(t, dan, acme, hideout.Id, "between us")
	attic := a.channel(t, dan, acme, "attic", object{"private": true})
	// Neither the owner's own private channel nor a public one nor a direct conversation is in the list.
	a.channel(t, ada, acme, "own", object{"private": true})
	a.channel(t, bob, acme, "town", nil)
	into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{danMember.Id}}), http.StatusCreated)

	listed := a.privateChannels(t, ada, acme)
	if got, want := privateChannelNames(listed), []string{"attic", "hideout"}; !slices.Equal(got, want) {
		t.Fatalf("private channels for the owner: %v, want %v", got, want)
	}
	if got := listed[1]; got.Id != hideout.Id || got.MemberCount != 2 || got.ActiveMemberCount != 2 ||
		!got.CreatedAt.Equal(hideout.CreatedAt) || got.LastMessageAt == nil || !got.LastMessageAt.Equal(newest.CreatedAt) {
		t.Errorf("hideout = %+v, want two active members and the time of %v", got, newest.CreatedAt)
	}
	if got := listed[0]; got.Id != attic.Id || got.MemberCount != 1 || got.ActiveMemberCount != 1 || got.LastMessageAt != nil {
		t.Errorf("attic = %+v, want one active member and no message", got)
	}

	// The response carries exactly these keys: no topic, no description, no member names, no content.
	raw := a.call(t, ada, http.MethodGet, spacePath(acme, "/private-channels"), nil)
	var page struct {
		Items []map[string]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(raw.body, &page); err != nil || len(page.Items) != 2 {
		t.Fatalf("list: %q (%v)", raw.body, err)
	}
	want := []string{"activeMemberCount", "createdAt", "etag", "id", "lastMessageAt", "memberCount", "name", "retention"}
	for _, item := range page.Items {
		if got := slices.Sorted(maps.Keys(item)); !slices.Equal(got, want) {
			t.Errorf("a private channel carries the keys %v, want %v", got, want)
		}
	}

	// Deactivated members still count as members, but not as active ones.
	a.setStatus(t, ada, acme, danMember.Id, "deactivated")
	a.setStatus(t, ada, acme, bobMember.Id, "deactivated")
	for _, channel := range a.privateChannels(t, ada, acme) {
		if channel.ActiveMemberCount != 0 {
			t.Errorf("%s has %d active members after all of them were deactivated", channel.Name, channel.ActiveMemberCount)
		}
	}

	// Only owners: this reaches past the promise of a private channel.
	if got := a.call(t, cy, http.MethodGet, spacePath(acme, "/private-channels"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("an admin lists the private channels: status %d, body %q", got.status, got.body)
	}
	a.setStatus(t, ada, acme, bobMember.Id, "active")
	if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/private-channels"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member lists the private channels: status %d, body %q", got.status, got.body)
	}
}

// docs/specification.md 3.5: an owner deletes a private channel only once none of its members is active in
// the space; a channel with an active member is managed by its members.
func TestOwnersDeleteOnlyPrivateChannelsWithoutAnActiveMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	danMember := a.join(t, ada, acme, dan, "member")

	hideout := a.channel(t, bob, acme, "hideout", object{"private": true})
	a.say(t, bob, acme, hideout.Id, "soon gone")
	attic := a.channel(t, bob, acme, "attic", object{"private": true})
	a.joinChannel(t, bob, acme, attic.Id, danMember.Id)
	own := a.channel(t, ada, acme, "own", object{"private": true})
	town := a.channel(t, bob, acme, "town", nil)
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{danMember.Id}}), http.StatusCreated)
	before := a.audits(t, acme, "channel.deleted")

	// A channel with one active member is theirs.
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, hideout.Id), nil); !got.failed(t, http.StatusConflict, "channel_has_members") {
		t.Errorf("delete a private channel with an active member: status %d, body %q", got.status, got.body)
	}
	a.setStatus(t, ada, acme, bobMember.Id, "deactivated")
	// One active member is enough, even when the others are deactivated.
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, attic.Id), nil); !got.failed(t, http.StatusConflict, "channel_has_members") {
		t.Errorf("delete a private channel with one active member left: status %d, body %q", got.status, got.body)
	}
	// What the list does not hold is not there for this route.
	for name, id := range map[string]uuid.UUID{
		"a public channel":               town.Id,
		"a direct conversation":          direct.Id,
		"a private channel of the owner": own.Id,
		"the main channel":               general.Id,
		"a channel that does not exist":  uuid.New(),
	} {
		if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("delete %s: status %d, body %q", name, got.status, got.body)
		}
	}
	// Only owners, and they are refused before the channel is looked for.
	for _, id := range []uuid.UUID{hideout.Id, uuid.New()} {
		if got := a.call(t, cy, http.MethodDelete, privateChannelPath(acme, id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("an admin deletes a private channel: status %d, body %q", got.status, got.body)
		}
		if got := a.call(t, dan, http.MethodDelete, privateChannelPath(acme, id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a member deletes a private channel: status %d, body %q", got.status, got.body)
		}
	}
	if n := a.audits(t, acme, "channel.deleted"); n != before {
		t.Fatalf("%d deletions in the audit log after refused requests, want %d", n, before)
	}

	// Orphaned: its only member is deactivated.
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, hideout.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete an orphaned private channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, hideout.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("delete it again: status %d, body %q", got.status, got.body)
	}
	if got := privateChannelNames(a.privateChannels(t, ada, acme)); !slices.Equal(got, []string{"attic"}) {
		t.Errorf("private channels after the deletion: %v, want [attic]", got)
	}
	// Who deleted it and that it was orphaned, on record; a job removes it as any deleted channel.
	if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'channel.deleted'
		and target_id = $2 and actor_id = (select id from memberships where space_id = $1 and account_id = $3)
		and data ->> 'reason' = 'orphaned'`, acme.Id, hideout.Id, ada.id); n != 1 {
		t.Errorf("%d entries in the audit log for the orphaned channel, want 1", n)
	}
	if got := a.jobs(t, "conversation_purge"); len(got) != 1 {
		t.Errorf("jobs to remove the channel: %v, want 1", got)
	}
	// Its name is free, and whoever comes back does not find it.
	a.channel(t, ada, acme, "hideout", nil)
	a.setStatus(t, ada, acme, bobMember.Id, "active")
	for _, conversation := range a.conversations(t, bob, acme) {
		if conversation.Id == hideout.Id {
			t.Error("the deleted channel is still among the conversations of its member")
		}
	}
	// Whoever removes its last member before the job has run deletes it no second time.
	if got := a.call(t, cy, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the last member of the deleted channel: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'channel.deleted'
		and target_id = $2`, acme.Id, hideout.Id); n != 1 {
		t.Errorf("%d entries in the audit log for the channel after its last member went, want 1", n)
	}
	if got := a.jobs(t, "conversation_purge"); len(got) != 1 {
		t.Errorf("jobs to remove the channel after its last member went: %v, want 1", got)
	}
	a.startWorker(t)
	eventually(t, "the removal of the channel", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", hideout.Id) == 0
	})
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", hideout.Id); n != 0 {
		t.Errorf("%d messages are left of the removed channel", n)
	}
}

// docs/specification.md 3.5: before somebody goes, whoever acts learns how many private channels go with
// them or are left without an active member: a number, without names.
func TestTheMemberDetailCountsThePrivateChannelsLeftBehind(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	danMember := a.join(t, ada, acme, dan, "member")
	eveMember := a.join(t, ada, acme, eve, "member")

	// Bob alone; Bob with Dan, who is active; Bob with Eve, who is deactivated. A public channel with Bob
	// alone counts for nothing: it stays when he goes.
	a.channel(t, bob, acme, "hideout", object{"private": true})
	attic := a.channel(t, bob, acme, "attic", object{"private": true})
	a.joinChannel(t, bob, acme, attic.Id, danMember.Id)
	cellar := a.channel(t, bob, acme, "cellar", object{"private": true})
	a.joinChannel(t, bob, acme, cellar.Id, eveMember.Id)
	a.channel(t, bob, acme, "town", nil)
	a.setStatus(t, ada, acme, eveMember.Id, "deactivated")

	counts := func(who *person, member uuid.UUID) (onlyMember, onlyActiveMember *int) {
		t.Helper()
		got := a.member(t, who, acme, member)
		return got.PrivateChannelsAsOnlyMember, got.PrivateChannelsAsOnlyActiveMember
	}
	for name, who := range map[string]*person{"the owner": ada, "an admin": cy, "the member itself": bob} {
		onlyMember, onlyActiveMember := counts(who, bobMember.Id)
		if onlyMember == nil || *onlyMember != 1 || onlyActiveMember == nil || *onlyActiveMember != 2 {
			t.Errorf("%s sees %v and %v, want 1 private channel bob is alone in and 2 he is the only active one in", name, onlyMember, onlyActiveMember)
		}
	}
	// Plain members do not learn it of others, nor an admin of an owner, whom they cannot remove; the list
	// carries it for nobody.
	if onlyMember, onlyActiveMember := counts(dan, bobMember.Id); onlyMember != nil || onlyActiveMember != nil {
		t.Errorf("another member sees %v and %v", onlyMember, onlyActiveMember)
	}
	if onlyMember, onlyActiveMember := counts(cy, acme.Membership.MemberId); onlyMember != nil || onlyActiveMember != nil {
		t.Errorf("an admin sees %v and %v of an owner", onlyMember, onlyActiveMember)
	}
	raw := a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil)
	var list struct {
		Items []map[string]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(raw.body, &list); err != nil {
		t.Fatal(err)
	}
	for _, item := range list.Items {
		if _, ok := item["privateChannelsAsOnlyMember"]; ok {
			t.Errorf("the member list carries the count: %s", item["id"])
		}
	}

	// What the numbers promised: removing bob deletes the channel he was alone in and leaves the one with
	// a deactivated member orphaned, for the owner to delete.
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := privateChannelNames(a.privateChannels(t, ada, acme)); !slices.Equal(got, []string{"attic", "cellar"}) {
		t.Errorf("private channels after bob went: %v, want [attic cellar]", got)
	}
	for _, channel := range a.privateChannels(t, ada, acme) {
		if channel.Name == "cellar" && channel.ActiveMemberCount != 0 {
			t.Errorf("cellar has %d active members, want 0", channel.ActiveMemberCount)
		}
	}
	if got := a.call(t, ada, http.MethodDelete, privateChannelPath(acme, cellar.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("delete the channel bob left orphaned: status %d, body %q", got.status, got.body)
	}
	// A removed member leaves nothing more behind.
	if onlyMember, onlyActiveMember := counts(ada, bobMember.Id); onlyMember != nil || onlyActiveMember != nil {
		t.Errorf("a removed member carries %v and %v", onlyMember, onlyActiveMember)
	}
}

// Every route gets a test from another space (AGENTS.md): an owner elsewhere neither lists these channels
// nor deletes them, not even through the path of a space of their own.
func TestPrivateChannelsOfASpaceStayInIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	globex := a.space(t, eve, "globex")
	hideout := a.channel(t, bob, acme, "hideout", object{"private": true})
	a.setStatus(t, ada, acme, bobMember.Id, "deactivated")

	for name, got := range map[string]answer{
		"list the other space":                   a.call(t, eve, http.MethodGet, spacePath(acme, "/private-channels"), nil),
		"delete in the other space":              a.call(t, eve, http.MethodDelete, privateChannelPath(acme, hideout.Id), nil),
		"delete it through the own space":        a.call(t, eve, http.MethodDelete, privateChannelPath(globex, hideout.Id), nil),
		"its owner deletes it through elsewhere": a.call(t, ada, http.MethodDelete, privateChannelPath(globex, hideout.Id), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.privateChannels(t, eve, globex); len(got) != 0 {
		t.Errorf("the owner of another space lists %v", privateChannelNames(got))
	}
	if got := privateChannelNames(a.privateChannels(t, ada, acme)); !slices.Equal(got, []string{"hideout"}) {
		t.Errorf("the channel is gone from its own space: %v", got)
	}
}
