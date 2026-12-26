//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func groupPath(space openapi.Space, group uuid.UUID, rest ...string) string {
	return spacePath(space, "/groups/", group.String()) + strings.Join(rest, "")
}

func groupMention(group uuid.UUID) string {
	return "<@&" + group.String() + ">"
}

// group creates a group as who; body may add to or replace what is sent.
func (a *app) group(t *testing.T, who *person, space openapi.Space, handle string, body object) openapi.Group {
	t.Helper()
	request := object{"handle": handle, "name": strings.ToUpper(handle[:1]) + handle[1:]}
	for key, value := range body {
		request[key] = value
	}
	return into[openapi.Group](t, a.call(t, who, http.MethodPost, spacePath(space, "/groups"), request), http.StatusCreated)
}

// addToGroup puts members into a group as who.
func (a *app) addToGroup(t *testing.T, who *person, space openapi.Space, group uuid.UUID, members ...uuid.UUID) {
	t.Helper()
	for _, member := range members {
		if got := a.call(t, who, http.MethodPut, groupPath(space, group, "/members/", member.String()), nil); got.status != http.StatusCreated {
			t.Fatalf("%s adds %s to the group: status %d, body %q", who.name, member, got.status, got.body)
		}
	}
}

// groupMembers returns the names of the members of a group, as the first page lists them.
func (a *app) groupMembers(t *testing.T, who *person, space openapi.Space, group uuid.UUID) []string {
	t.Helper()
	list := into[openapi.GroupMemberList](t, a.call(t, who, http.MethodGet, groupPath(space, group, "/members"), nil), http.StatusOK)
	names := []string{}
	for _, item := range list.Items {
		names = append(names, item.Member.Name)
	}
	return names
}

// crowd puts n active members with accounts of their own into the space and the group, past the API: as
// many as a test of the limits needs. Their e-mail addresses start with prefix.
func (a *app) crowd(t *testing.T, space openapi.Space, group uuid.UUID, prefix string, n int) {
	t.Helper()
	a.sql(t, `
		with made as (
			insert into accounts (id, keycloak_id, email)
			select gen_random_uuid(), 'kc-' || $2 || i, $2 || i || '@example.com'
			from generate_series(1, $3::integer) i
			returning id),
		joined as (
			insert into memberships (space_id, id, account_id, role, status)
			select $1, gen_random_uuid(), id, 'member', 'active' from made
			returning id)
		insert into user_group_members (space_id, group_id, member_id)
		select $1, $4, id from joined`, space.Id, prefix, n, group)
}

// mentionCount is how many unread messages of the conversation mention who.
func (a *app) mentionCount(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) int64 {
	t.Helper()
	seen := a.conversation(t, who, space, conversation)
	if seen.Membership == nil {
		t.Fatalf("%s does not belong to %s", who.name, conversation)
	}
	return seen.Membership.MentionCount
}

func (a *app) spaceSettings(t *testing.T, who *person, space openapi.Space, settings object) {
	t.Helper()
	current := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK)
	if got := a.call(t, who, http.MethodPatch, spacePath(space), object{"settings": settings}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("change settings: status %d, body %q", got.status, got.body)
	}
}

// Owners and admins manage groups; with the setting, a member creates groups and manages those of their own,
// and nobody else's. Every member sees every group with its members (docs/specification.md 3.21).
func TestGroupsAreManagedByOwnersAndAdminsOrWhoCreatedThem(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "admin")

	created := a.call(t, ada, http.MethodPost, spacePath(acme, "/groups"), object{"handle": "design", "name": "Design team", "description": "Pixels"})
	design := into[openapi.Group](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != groupPath(acme, design.Id) {
		t.Errorf("Location = %q, want %q", location, groupPath(acme, design.Id))
	}
	if design.Handle != "design" || design.Name != "Design team" || design.Description != "Pixels" || design.MemberCount != 0 || design.CreatedBy != a.mainMember(t, ada, acme) {
		t.Errorf("created group = %+v", design)
	}
	a.addToGroup(t, cy, acme, design.Id, bobMember.Id)
	// Adding somebody twice is no error; the answer says that nothing changed.
	if got := a.call(t, ada, http.MethodPut, groupPath(acme, design.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusOK {
		t.Errorf("adding a member twice: status %d, body %q", got.status, got.body)
	}
	// Every member sees the group and who is in it.
	listed := into[openapi.GroupList](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/groups"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].Id != design.Id || listed.Items[0].MemberCount != 1 || !listed.Items[0].Belongs {
		t.Errorf("bob lists %+v", listed.Items)
	}
	// Whether one belongs to it is one's own: the owner who made the group is not in it.
	if got := into[openapi.Group](t, a.call(t, ada, http.MethodGet, groupPath(acme, design.Id), nil), http.StatusOK); got.Belongs || got.MemberCount != 1 {
		t.Errorf("ada sees %+v", got)
	}
	if got := a.groupMembers(t, bob, acme, design.Id); !slices.Equal(got, []string{"Bob"}) {
		t.Errorf("bob sees the members %v", got)
	}

	// A plain member manages nothing while the setting is off, not even to create a group.
	if got := a.call(t, bob, http.MethodPost, spacePath(acme, "/groups"), object{"handle": "mine", "name": "Mine"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member creates a group: status %d, body %q", got.status, got.body)
	}
	for name, got := range map[string]answer{
		"rename": a.call(t, bob, http.MethodPatch, groupPath(acme, design.Id), object{"name": "Taken"}, ifMatch(design.Etag)),
		"add":    a.call(t, bob, http.MethodPut, groupPath(acme, design.Id, "/members/", cyMember.Id.String()), nil),
		"remove": a.call(t, bob, http.MethodDelete, groupPath(acme, design.Id, "/members/", bobMember.Id.String()), nil),
		"delete": a.call(t, bob, http.MethodDelete, groupPath(acme, design.Id), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a member may %s a group of somebody else: status %d, body %q", name, got.status, got.body)
		}
	}

	// With the setting, members create groups and manage their own, still not those of others.
	a.spaceSettings(t, ada, acme, object{"membersMayManageGroups": true})
	mine := a.group(t, bob, acme, "mine", nil)
	if mine.CreatedBy != bobMember.Id {
		t.Errorf("bob's group was created by %s", mine.CreatedBy)
	}
	a.addToGroup(t, bob, acme, mine.Id, cyMember.Id)
	if got := a.call(t, bob, http.MethodPatch, groupPath(acme, design.Id), object{"name": "Taken"}, ifMatch(design.Etag)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob renames ada's group with the setting on: status %d, body %q", got.status, got.body)
	}
	// Owners and admins manage the groups of members as well.
	if got := a.call(t, cy, http.MethodDelete, groupPath(acme, mine.Id, "/members/", cyMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Errorf("an admin takes a member out of bob's group: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, cy, http.MethodDelete, groupPath(acme, mine.Id, "/members/", cyMember.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("taking out who is not in the group: status %d, body %q", got.status, got.body)
	}
	// Once the setting is off again, bob no longer manages even his own group.
	a.spaceSettings(t, ada, acme, object{"membersMayManageGroups": false})
	if got := a.call(t, bob, http.MethodDelete, groupPath(acme, mine.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob deletes his group with the setting off: status %d, body %q", got.status, got.body)
	}

	// A change needs the version it is based on, and handles are unique among the groups of the space.
	if got := a.call(t, ada, http.MethodPatch, groupPath(acme, design.Id), object{"name": "Design"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("change without If-Match: status %d, body %q", got.status, got.body)
	}
	renamed := into[openapi.Group](t, a.call(t, ada, http.MethodPatch, groupPath(acme, design.Id), object{"handle": "designers", "description": ""}, ifMatch(design.Etag)), http.StatusOK)
	if renamed.Handle != "designers" || renamed.Name != "Design team" || renamed.Description != "" || renamed.Etag == design.Etag {
		t.Errorf("renamed group = %+v", renamed)
	}
	if got := a.call(t, ada, http.MethodPatch, groupPath(acme, design.Id), object{"name": "Old"}, ifMatch(design.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change on an outdated version: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, groupPath(acme, design.Id), object{"handle": "mine"}, ifMatch(renamed.Etag)); !got.failed(t, http.StatusConflict, "group_handle_taken") {
		t.Errorf("renaming to the handle of another group: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/groups"), object{"handle": "mine", "name": "Again"}); !got.failed(t, http.StatusConflict, "group_handle_taken") {
		t.Errorf("creating a group with a handle that is taken: status %d, body %q", got.status, got.body)
	}
	// A channel and a group may share a name: the mention is the id.
	a.group(t, ada, acme, "general", nil)
	// Handles follow the rules of a channel name; the server rewrites nothing.
	for handle, code := range map[string]string{
		"": "required", "Design": "invalid", "with space": "invalid", "-": "invalid", strings.Repeat("x", 81): "too_long", "a@b": "invalid",
		// @channel and @here address everybody.
		"channel": "reserved", "here": "reserved",
	} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/groups"), object{"handle": handle, "name": "X"})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"handle: " + code}) {
			t.Errorf("handle %q: status %d, body %q", handle, got.status, got.body)
		}
	}
	for name, body := range map[string]object{
		"no name":          {"handle": "x1", "name": " "},
		"a long name":      {"handle": "x2", "name": strings.Repeat("n", 81)},
		"long description": {"handle": "x3", "name": "X", "description": strings.Repeat("d", 1001)},
	} {
		if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/groups"), body); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}

	if got := a.call(t, ada, http.MethodDelete, groupPath(acme, design.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, groupPath(acme, design.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a deleted group: status %d, body %q", got.status, got.body)
	}
	for action, want := range map[string]int{
		"group.created": 3, "group.updated": 1, "group.deleted": 1, "group.member_added": 2, "group.member_removed": 1,
	} {
		if got := a.audits(t, acme, action); got != want {
			t.Errorf("%d audit entries %s, want %d", got, action, want)
		}
	}
}

// mainMember returns the member id of who in the space.
func (a *app) mainMember(t *testing.T, who *person, space openapi.Space) uuid.UUID {
	t.Helper()
	return into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK).Membership.MemberId
}

// A space has at most 200 groups and a group at most 1000 members, deactivated ones included.
func TestGroupsHaveLimits(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	owner := a.mainMember(t, ada, acme)
	a.sql(t, `insert into user_groups (space_id, id, handle, name, created_by)
		select $1, gen_random_uuid(), 'planted-' || i, 'Planted', $2 from generate_series(1, 199) i`, acme.Id, owner)
	last := a.group(t, ada, acme, "last", nil)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/groups"), object{"handle": "one-more", "name": "X"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("group 201: status %d, body %q", got.status, got.body)
	}
	// The list pages through all of them, by handle.
	var handles []string
	path := spacePath(acme, "/groups?limit=100")
	for {
		page := into[openapi.GroupList](t, a.call(t, bob, http.MethodGet, path, nil), http.StatusOK)
		for _, group := range page.Items {
			handles = append(handles, group.Handle)
		}
		if page.NextCursor == nil {
			break
		}
		path = spacePath(acme, "/groups?limit=100&cursor="+*page.NextCursor)
	}
	if len(handles) != 200 || handles[0] != "last" || handles[1] != "planted-1" || handles[2] != "planted-2" || handles[11] != "planted-11" {
		t.Errorf("%d groups listed, starting %v", len(handles), handles[:min(len(handles), 12)])
	}

	a.crowd(t, acme, last.Id, "crowd", 999)
	a.sql(t, "update memberships set status = 'deactivated' where space_id = $1 and account_id in (select id from accounts where email = 'crowd1@example.com')", acme.Id)
	a.addToGroup(t, ada, acme, last.Id, bobMember.Id)
	if got := into[openapi.Group](t, a.call(t, ada, http.MethodGet, groupPath(acme, last.Id), nil), http.StatusOK); got.MemberCount != 999 {
		t.Errorf("the group counts %d active members, want 999 of 1000", got.MemberCount)
	}
	ownerAnswer := a.call(t, ada, http.MethodPut, groupPath(acme, last.Id, "/members/", owner.String()), nil)
	if !ownerAnswer.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("member 1001: status %d, body %q", ownerAnswer.status, ownerAnswer.body)
	}

	// A message names at most five groups; they do not count toward the 50 members it may name.
	general := a.mainChannel(t, ada, acme)
	a.sql(t, "delete from user_groups where space_id = $1 and handle like 'planted-%'", acme.Id)
	var groups, members []string
	for i := range 6 {
		groups = append(groups, groupMention(a.group(t, ada, acme, fmt.Sprintf("five-%d", i), nil).Id))
	}
	for range 50 {
		members = append(members, mention(uuid.New()))
	}
	full := strings.Join(members, " ") + " " + strings.Join(groups[:5], " ")
	if got := a.post(t, ada, acme, general.Id, uuid.NewString(), full); got.status != http.StatusCreated {
		t.Errorf("50 members and 5 groups: status %d, body %q", got.status, got.body)
	}
	if got := a.post(t, ada, acme, general.Id, uuid.NewString(), strings.Join(groups, " ")); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("6 groups: status %d, body %q", got.status, got.body)
	}
}

// Only active members join a group; a deactivated member stays and counts for nothing, and whoever leaves
// the space or is removed leaves its groups.
func TestWhoLeavesTheSpaceLeavesItsGroups(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id, cyMember.Id, danMember.Id)

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.groupMembers(t, ada, acme, design.Id); !slices.Equal(got, []string{"Bob", "Cy", "Dan"}) {
		t.Errorf("after deactivating cy the group lists %v", got)
	}
	if got := into[openapi.Group](t, a.call(t, ada, http.MethodGet, groupPath(acme, design.Id), nil), http.StatusOK); got.MemberCount != 2 {
		t.Errorf("the group counts %d active members, want 2", got.MemberCount)
	}
	other := a.group(t, ada, acme, "other", nil)
	if got := a.call(t, ada, http.MethodPut, groupPath(acme, other.Id, "/members/", cyMember.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("adding a deactivated member: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPut, groupPath(acme, other.Id, "/members/", uuid.NewString()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("adding nobody: status %d, body %q", got.status, got.body)
	}

	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, danMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.groupMembers(t, ada, acme, design.Id); !slices.Equal(got, []string{"Cy"}) {
		t.Errorf("after bob left and dan was removed the group lists %v", got)
	}
	// Coming back is a fresh start: no group takes anybody back by itself.
	a.join(t, ada, acme, bob, "member")
	if got := a.groupMembers(t, ada, acme, design.Id); !slices.Equal(got, []string{"Cy"}) {
		t.Errorf("after bob came back the group lists %v", got)
	}
}

// A group mention mentions every member of the group who belongs to the conversation at the moment of
// sending, as if each had been named: for the counters and for notifications. Later changes to the group
// do not rewrite the past, and a deleted group's token stays text.
func TestAGroupMentionCountsForItsMembersInTheConversation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	eveMember := a.join(t, ada, acme, eve, "member")
	a.startWorker(t)
	team := a.channel(t, ada, acme, "team", nil)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id, eveMember.Id} {
		a.joinChannel(t, ada, acme, team.Id, member)
	}
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id, cyMember.Id, danMember.Id)

	said := a.say(t, ada, acme, team.Id, "review please "+groupMention(design.Id))
	if len(said.GroupMentions) != 1 || said.GroupMentions[0] != (openapi.GroupRef{Id: design.Id, Handle: "design"}) || len(said.Mentions) != 0 {
		t.Errorf("the message mentions %+v and %+v", said.GroupMentions, said.Mentions)
	}
	a.told(t)
	mentioned := map[uuid.UUID]openapi.NotificationKind{said.Id: openapi.NotificationKindMention}
	a.hears(t, bob, mentioned)
	a.hears(t, cy, mentioned)
	// dan is in the group but not in the channel, eve in the channel but not in the group.
	a.hears(t, dan, nil)
	a.hears(t, eve, nil)
	for who, want := range map[*person]int64{bob: 1, cy: 1, eve: 0, ada: 0} {
		if got := a.mentionCount(t, who, acme, team.Id); got != want {
			t.Errorf("%s counts %d mentions, want %d", who.name, got, want)
		}
	}
	// A member of the group who joins the channel later was not mentioned.
	a.joinChannel(t, ada, acme, team.Id, danMember.Id)
	if got := a.mentionCount(t, dan, acme, team.Id); got != 0 {
		t.Errorf("dan, who joined after the message, counts %d mentions", got)
	}

	// Later changes to the group do not rewrite the past, nor does an edit that keeps the group.
	if got := a.call(t, ada, http.MethodDelete, groupPath(acme, design.Id, "/members/", bobMember.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove bob from the group: status %d", got.status)
	}
	a.addToGroup(t, ada, acme, design.Id, eveMember.Id)
	edit := func(text string) {
		t.Helper()
		if got := a.call(t, ada, http.MethodPatch, messagePath(acme, team.Id, said.Id), object{"body": text}); got.status != http.StatusOK {
			t.Fatalf("edit: status %d, body %q", got.status, got.body)
		}
	}
	edit("review this please " + groupMention(design.Id))
	for who, want := range map[*person]int64{bob: 1, cy: 1, eve: 0} {
		if got := a.mentionCount(t, who, acme, team.Id); got != want {
			t.Errorf("after the change to the group and an edit, %s counts %d mentions, want %d", who.name, got, want)
		}
	}
	// An edit that drops the group drops its mentions; one that brings it back mentions the group as it is now.
	edit("never mind")
	for who, want := range map[*person]int64{bob: 0, cy: 0, eve: 0} {
		if got := a.mentionCount(t, who, acme, team.Id); got != want {
			t.Errorf("after the edit dropped the group, %s counts %d mentions, want %d", who.name, got, want)
		}
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", said.Id); n != 0 {
		t.Errorf("after the edit dropped the group the message has %d mentions", n)
	}
	edit("review please " + groupMention(design.Id))
	for who, want := range map[*person]int64{bob: 0, cy: 1, eve: 1} {
		if got := a.mentionCount(t, who, acme, team.Id); got != want {
			t.Errorf("after mentioning the group anew, %s counts %d mentions, want %d", who.name, got, want)
		}
	}
	// dan is in the channel by now and therefore mentioned; the message is older than his joining, though, and
	// counts as read for him.
	if n := a.count(t, "select count(*) from mentions where message_id = $1 and member_id = $2", said.Id, danMember.Id); n != 1 {
		t.Errorf("dan is mentioned %d times after the group was mentioned anew, want once", n)
	}
	// An edit notifies nobody anew.
	a.told(t)
	a.hears(t, eve, nil)

	// A deleted group's token stays text in old messages, and whom it mentioned stays mentioned.
	if got := a.call(t, ada, http.MethodDelete, groupPath(acme, design.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete group: status %d", got.status)
	}
	shown := into[openapi.Message](t, a.call(t, cy, http.MethodGet, messagePath(acme, team.Id, said.Id), nil), http.StatusOK)
	if len(shown.GroupMentions) != 0 || !strings.Contains(shown.Body, groupMention(design.Id)) {
		t.Errorf("a message of a deleted group shows %+v, body %q", shown.GroupMentions, shown.Body)
	}
	if got := a.mentionCount(t, cy, acme, team.Id); got != 1 {
		t.Errorf("after the group was deleted cy counts %d mentions, want 1", got)
	}
	// A deleted message loses the mentions of its groups, as any other.
	again := a.group(t, ada, acme, "again", nil)
	a.addToGroup(t, ada, acme, again.Id, cyMember.Id)
	gone := a.say(t, ada, acme, team.Id, "one more "+groupMention(again.Id))
	if n := a.count(t, "select count(*) from mentions where message_id = $1", gone.Id); n != 1 {
		t.Fatalf("the message mentions %d members through its group, want cy", n)
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, team.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete message: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", gone.Id); n != 0 {
		t.Errorf("a deleted message keeps %d mentions", n)
	}
	// A group of nobody is text: it mentions nobody and needs no right.
	ghost := a.say(t, bob, acme, team.Id, "hello "+groupMention(uuid.New()))
	if len(ghost.GroupMentions) != 0 {
		t.Errorf("a token without a group mentions %+v", ghost.GroupMentions)
	}
}

// A group of more than 50 active members is a broadcast: in a channel it needs the right of @channel. Below,
// and in a direct message, anybody may mention it.
func TestALargeGroupIsABroadcast(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.spaceSettings(t, ada, acme, object{"membersMayMentionChannel": false})
	large := a.group(t, ada, acme, "large", nil)
	a.crowd(t, acme, large.Id, "many", 50)

	if got := a.post(t, bob, acme, general.Id, uuid.NewString(), "hi "+groupMention(large.Id)); got.status != http.StatusCreated {
		t.Errorf("a group of 50 by a member: status %d, body %q", got.status, got.body)
	}
	a.addToGroup(t, ada, acme, large.Id, bobMember.Id)
	if got := a.post(t, bob, acme, general.Id, uuid.NewString(), "hi "+groupMention(large.Id)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a group of 51 by a member who may not use @channel: status %d, body %q", got.status, got.body)
	}
	// Nor in an answer or an edit.
	root := a.say(t, bob, acme, general.Id, "a question")
	if got := a.call(t, bob, http.MethodPost, messagePath(acme, general.Id, root.Id)+"/replies", object{"clientId": uuid.NewString(), "body": groupMention(large.Id)}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a group of 51 in an answer: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPatch, messagePath(acme, general.Id, root.Id), object{"body": groupMention(large.Id)}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a group of 51 in an edit: status %d, body %q", got.status, got.body)
	}
	if got := a.post(t, ada, acme, general.Id, uuid.NewString(), "hi "+groupMention(large.Id)); got.status != http.StatusCreated {
		t.Errorf("a group of 51 by the owner: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{a.mainMember(t, ada, acme)}}), http.StatusCreated)
	if got := a.post(t, bob, acme, direct.Id, uuid.NewString(), "hi "+groupMention(large.Id)); got.status != http.StatusCreated {
		t.Errorf("a group of 51 in a direct message: status %d, body %q", got.status, got.body)
	}
	// A deactivated member counts for nothing.
	a.sql(t, "update memberships set status = 'deactivated' where space_id = $1 and account_id in (select id from accounts where email = 'many1@example.com')", acme.Id)
	if got := a.post(t, bob, acme, general.Id, uuid.NewString(), "hi "+groupMention(large.Id)); got.status != http.StatusCreated {
		t.Errorf("a group of 50 active and one deactivated member: status %d, body %q", got.status, got.body)
	}
	// With the setting, members may.
	a.spaceSettings(t, ada, acme, object{"membersMayMentionChannel": true})
	a.sql(t, "update memberships set status = 'active' where space_id = $1 and account_id in (select id from accounts where email = 'many1@example.com')", acme.Id)
	if got := a.post(t, bob, acme, general.Id, uuid.NewString(), "hi "+groupMention(large.Id)); got.status != http.StatusCreated {
		t.Errorf("a group of 51 by a member who may use @channel: status %d, body %q", got.status, got.body)
	}
}

// In an answer, a group mention notifies the members of the group who belong to the conversation, as a
// mention, but makes nobody follow the thread. The notification stays unread until they read the thread.
func TestAGroupMentionInAnAnswerNotifiesWithoutFollowing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	a.startWorker(t)
	team := a.channel(t, ada, acme, "team", nil)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id} {
		a.joinChannel(t, ada, acme, team.Id, member)
	}
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id, cyMember.Id, danMember.Id)
	root := a.say(t, ada, acme, team.Id, "the new logo")
	// bob follows since he answered; cy does not follow; dan is not in the channel.
	first := a.reply(t, bob, acme, team.Id, root.Id, "nice")
	called := a.reply(t, ada, acme, team.Id, root.Id, groupMention(design.Id)+" what do you think?")
	a.told(t)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{called.Id: openapi.NotificationKindMention})
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{called.Id: openapi.NotificationKindMention})
	a.hears(t, dan, nil)
	thread := a.thread(t, cy, acme, team.Id, root.Id)
	if thread.Following || thread.NoticeSeq == nil || *thread.NoticeSeq != called.Seq {
		t.Errorf("cy sees the thread as %+v, want not following with a notice at %d", thread, called.Seq)
	}
	if got := a.thread(t, bob, acme, team.Id, root.Id); !got.Following || got.NoticeSeq != nil {
		t.Errorf("bob, who follows, sees the thread as %+v", got)
	}
	// A further answer reaches who follows, and cy still does not follow.
	more := a.reply(t, bob, acme, team.Id, root.Id, "I like it")
	a.told(t)
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{called.Id: openapi.NotificationKindMention})
	// The answer does not count at the channel.
	if got := a.mentionCount(t, cy, acme, team.Id); got != 0 {
		t.Errorf("an answer counts %d mentions at the channel", got)
	}
	// Reading the thread before the notice leaves it; reading up to it marks it read.
	read := func(seq int64) openapi.Thread {
		t.Helper()
		return into[openapi.Thread](t, a.call(t, cy, http.MethodPut, threadPath(acme, team.Id, root.Id, "/read-state"), object{"lastReadSeq": seq}), http.StatusOK)
	}
	if got := read(first.Seq); got.NoticeSeq == nil || got.Following {
		t.Errorf("after reading up to the first answer cy sees %+v", got)
	}
	if got := read(more.Seq); got.NoticeSeq != nil || got.Following || got.LastReadSeq != 0 {
		t.Errorf("after reading the thread cy sees %+v", got)
	}
	a.hears(t, cy, nil)

	// Unfollowing leaves nothing behind that would count as unread without the read state of following.
	again := a.reply(t, ada, acme, team.Id, root.Id, groupMention(design.Id)+" one more thing")
	a.told(t)
	a.hears(t, cy, map[uuid.UUID]openapi.NotificationKind{again.Id: openapi.NotificationKindMention})
	if got := a.call(t, cy, http.MethodPut, threadPath(acme, team.Id, root.Id, "/subscription"), nil); got.status != http.StatusOK {
		t.Fatalf("follow: status %d, body %q", got.status, got.body)
	}
	a.hears(t, cy, nil)
	if got := a.call(t, cy, http.MethodDelete, threadPath(acme, team.Id, root.Id, "/subscription"), nil); got.status != http.StatusNoContent {
		t.Fatalf("unfollow: status %d, body %q", got.status, got.body)
	}
	a.hears(t, cy, nil)
	if got := a.thread(t, cy, acme, team.Id, root.Id); got.NoticeSeq != nil {
		t.Errorf("after unfollowing cy has a notice at %d", *got.NoticeSeq)
	}
	// Both mentions stay in the activity, as read ones, and following the thread again does not bring them back.
	activity := func(when string) {
		t.Helper()
		list := a.activityOf(t, cy, acme, "?kind=mention")
		if got := activityMessages(list); !slices.Equal(got, []uuid.UUID{again.Id, called.Id}) || list.Items[0].Unread || list.Items[1].Unread || a.activityCounter(t, cy, acme) != 0 {
			t.Errorf("%s cy's activity is %+v", when, list.Items)
		}
	}
	activity("after unfollowing")
	if got := a.call(t, cy, http.MethodPut, threadPath(acme, team.Id, root.Id, "/subscription"), nil); got.status != http.StatusOK {
		t.Fatalf("follow again: status %d, body %q", got.status, got.body)
	}
	activity("after following again")
}

// "Add" in a channel takes a group: its active members who are not in the channel join once, and the
// channel keeps no link to the group.
func TestAddingAGroupToAChannelAddsItsMembersOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	eveMember := a.join(t, ada, acme, eve, "member")
	design := a.group(t, ada, acme, "design", nil)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id, cyMember.Id, danMember.Id)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, danMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	a.joinChannel(t, ada, acme, secret.Id, bobMember.Id)
	add := func(who *person, channel, group uuid.UUID) answer {
		return a.call(t, who, http.MethodPost, conversationPath(acme, channel, "/members"), object{"groupId": group})
	}

	added := into[openapi.ConversationMembersAdded](t, add(bob, secret.Id, design.Id), http.StatusOK)
	if added.Added != 1 {
		t.Errorf("adding the group took in %d members, want cy alone", added.Added)
	}
	members := into[openapi.ConversationMemberList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, secret.Id, "/members"), nil), http.StatusOK)
	var names []string
	for _, member := range members.Items {
		names = append(names, member.Member.Name)
	}
	if !slices.Equal(names, []string{"Ada", "Bob", "Cy"}) {
		t.Errorf("the channel has the members %v", names)
	}
	if got := a.conversation(t, ada, acme, secret.Id); got.MemberCount != 3 {
		t.Errorf("the channel counts %d members", got.MemberCount)
	}
	if got := into[openapi.ConversationMembersAdded](t, add(ada, secret.Id, design.Id), http.StatusOK); got.Added != 0 {
		t.Errorf("adding the group again took in %d members", got.Added)
	}
	// No standing link: whoever joins the group later is not in the channel.
	a.addToGroup(t, ada, acme, design.Id, eveMember.Id)
	if got := a.call(t, eve, http.MethodGet, conversationPath(acme, secret.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("eve, who joined the group later, sees the channel: status %d", got.status)
	}
	if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'channel.member_added' and data->>'group' = $2`, acme.Id, design.Id.String()); n != 1 {
		t.Errorf("%d audit entries for adding the group, want 1", n)
	}

	// Who may not add to the channel may not add a group either; who does not see it gets not_found.
	if got := add(eve, secret.Id, design.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("somebody outside the private channel adds a group: status %d, body %q", got.status, got.body)
	}
	if got := add(bob, secret.Id, uuid.New()); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("adding a group that does not exist: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPost, conversationPath(acme, secret.Id, "/members"), object{}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("adding without a group: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	if got := add(bob, direct.Id, design.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("adding a group to a direct message: status %d, body %q", got.status, got.body)
	}
	archived := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, archived, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	if got := add(ada, archived.Id, design.Id); !got.failed(t, http.StatusConflict, "conversation_archived") {
		t.Errorf("adding a group to an archived channel: status %d, body %q", got.status, got.body)
	}
}

// A group belongs to its space: from another space it does not exist, not by its id in a route, not as a
// mention and not to be added to a channel.
func TestAGroupOfAnotherSpaceDoesNotExist(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	eveInAcme := a.join(t, ada, acme, eve, "admin")
	theirs := a.group(t, eve, globex, "design", nil)
	a.addToGroup(t, eve, globex, theirs.Id, a.mainMember(t, eve, globex))
	ours := a.group(t, ada, acme, "ours", nil)

	for name, got := range map[string]answer{
		"get":          a.call(t, ada, http.MethodGet, groupPath(acme, theirs.Id), nil),
		"members":      a.call(t, ada, http.MethodGet, groupPath(acme, theirs.Id, "/members"), nil),
		"change":       a.call(t, ada, http.MethodPatch, groupPath(acme, theirs.Id), object{"name": "Taken"}, ifMatch(theirs.Etag)),
		"delete":       a.call(t, ada, http.MethodDelete, groupPath(acme, theirs.Id), nil),
		"add a member": a.call(t, ada, http.MethodPut, groupPath(acme, theirs.Id, "/members/", eveInAcme.Id.String()), nil),
		// A member of another space is nobody here.
		"add somebody of another space": a.call(t, ada, http.MethodPut, groupPath(acme, ours.Id, "/members/", a.mainMember(t, eve, globex).String()), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s across spaces: status %d, body %q", name, got.status, got.body)
		}
	}
	listed := into[openapi.GroupList](t, a.call(t, eve, http.MethodGet, spacePath(acme, "/groups"), nil), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].Id != ours.Id {
		t.Errorf("eve lists the groups of acme as %+v", listed.Items)
	}

	general := a.mainChannel(t, ada, acme)
	said := a.say(t, eve, acme, general.Id, "hello "+groupMention(theirs.Id))
	if len(said.GroupMentions) != 0 {
		t.Errorf("a group of another space is mentioned: %+v", said.GroupMentions)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", said.Id); n != 0 {
		t.Errorf("the mention of a group of another space wrote %d rows", n)
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/members"), object{"groupId": theirs.Id}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("adding a group of another space to a channel: status %d, body %q", got.status, got.body)
	}
	if got := a.groupMembers(t, eve, globex, theirs.Id); !slices.Equal(got, []string{"Eve"}) {
		t.Errorf("the group of globex lists %v after all this", got)
	}
}

// Whom a message mentions through its groups may be more than a page of the job: they are told page by
// page, all of them, before anybody else.
func TestAGroupMentionTellsEveryMemberInPages(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	crew := a.group(t, ada, acme, "crew", nil)
	const size = 120
	a.crowd(t, acme, crew.Id, "crew", size)
	a.sql(t, `insert into conversation_members (space_id, conversation_id, member_id, last_read_seq)
		select space_id, $2, member_id, 0 from user_group_members where space_id = $1 and group_id = $3`, acme.Id, general.Id, crew.Id)
	said := a.say(t, ada, acme, general.Id, "all hands "+groupMention(crew.Id))
	if n := a.count(t, "select count(*) from mentions where message_id = $1", said.Id); n != size {
		t.Fatalf("the mention wrote %d rows, want %d", n, size)
	}
	// Pages of 50 at least, whatever the job is set to: three pages of those it names.
	a.notify(t, acme, said.Id, 10)
	if n := a.count(t, "select count(*) from notifications where message_id = $1 and kind = 'mention'", said.Id); n != size {
		t.Errorf("%d notifications for a group of %d", n, size)
	}
}

// Every member of the space hears that its groups changed, and nobody outside it. Whoever leaves the space and
// thereby its groups makes the members news: the browsers reload the groups with them.
func TestTheSpaceHearsOfItsGroups(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.space(t, eve, "globex")
	l := a.startRealtime(t)
	adaTab, bobTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, eve)
	all := []*tab{adaTab, bobTab, eveTab}

	design := a.group(t, ada, acme, "design", nil)
	adaTab.hears(t, "groups.changed")
	bobTab.hears(t, "groups.changed")
	l.quiet(t, all...)
	a.addToGroup(t, ada, acme, design.Id, bobMember.Id)
	adaTab.hears(t, "groups.changed")
	bobTab.hears(t, "groups.changed")
	l.quiet(t, all...)

	// bob leaves: his connections stop listening first, the others hear of the member, once.
	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	bobTab.hears(t, "memberships.changed")
	adaTab.hears(t, "members.changed")
	l.quiet(t, adaTab, eveTab)
	if got := a.groupMembers(t, ada, acme, design.Id); len(got) != 0 {
		t.Errorf("after bob left the group lists %v", got)
	}
}
