//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Channel groups of one's own (docs/specification.md 3.24).

func channelGroupsPath(space openapi.Space, member uuid.UUID, rest ...string) string {
	return memberPath(space, member) + "/channel-groups" + strings.Join(rest, "")
}

func channelGroupPath(space openapi.Space, member, group uuid.UUID, rest ...string) string {
	return channelGroupsPath(space, member, "/", group.String()) + strings.Join(rest, "")
}

func channelGroupChannelPath(space openapi.Space, member, group, conversation uuid.UUID) string {
	return channelGroupPath(space, member, group, "/channels/", conversation.String())
}

// channelGroup creates a channel group of member as who.
func (a *app) channelGroup(t *testing.T, who *person, space openapi.Space, member uuid.UUID, body object) openapi.ChannelGroup {
	t.Helper()
	return into[openapi.ChannelGroup](t, a.call(t, who, http.MethodPost, channelGroupsPath(space, member), body), http.StatusCreated)
}

// channelGroups returns the channel groups of member as who reads them.
func (a *app) channelGroups(t *testing.T, who *person, space openapi.Space, member uuid.UUID) []openapi.ChannelGroup {
	t.Helper()
	return into[openapi.ChannelGroupList](t, a.call(t, who, http.MethodGet, channelGroupsPath(space, member), nil), http.StatusOK).Items
}

// putIntoGroup puts a channel into a group of member as who, at position if it is not nil, and returns the group.
func (a *app) putIntoGroup(t *testing.T, who *person, space openapi.Space, member, group, conversation uuid.UUID, position *int) openapi.ChannelGroup {
	t.Helper()
	body := object{}
	if position != nil {
		body["position"] = *position
	}
	return into[openapi.ChannelGroup](t, a.call(t, who, http.MethodPut, channelGroupChannelPath(space, member, group, conversation), body), http.StatusOK)
}

// layout shows groups as "name: channel channel | name: …", with the channels named by names.
func layout(groups []openapi.ChannelGroup, names map[uuid.UUID]string) string {
	var parts []string
	for _, group := range groups {
		part := group.Name + ":"
		for _, id := range group.ConversationIds {
			name, ok := names[id]
			if !ok {
				name = id.String()
			}
			part += " " + name
		}
		if group.Collapsed {
			part += " (collapsed)"
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, " | ")
}

func at(n int) *int { return &n }

// A member makes groups, fills, orders, renames, collapses and deletes them; every tab of theirs hears each change
// and nobody else, and what changes nothing tells nobody.
func TestAMemberSortsTheirChannelsIntoGroupsOfTheirOwn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	adaMember := acme.Membership.MemberId
	general := a.mainChannel(t, ada, acme)
	one, two, three := a.channel(t, ada, acme, "one", nil), a.channel(t, ada, acme, "two", nil), a.channel(t, ada, acme, "three", nil)
	names := map[uuid.UUID]string{general.Id: "general", one.Id: "one", two.Id: "two", three.Id: "three"}
	l := a.startRealtime(t)
	adaTab, adaPhone, bobTab := l.open(t, ada), l.open(t, ada), l.open(t, bob)
	heard := func() {
		t.Helper()
		for _, device := range []*tab{adaTab, adaPhone} {
			if got := device.hears(t, "channel-groups.changed")[0]; got.SpaceID != acme.Id || got.ConversationID != uuid.Nil {
				t.Errorf("%s heard %+v", device.who.name, got)
			}
		}
		l.quiet(t, adaTab, adaPhone, bobTab)
	}
	silent := func() {
		t.Helper()
		l.quiet(t, adaTab, adaPhone, bobTab)
	}
	check := func(what, want string) {
		t.Helper()
		if got := layout(a.channelGroups(t, ada, acme, adaMember), names); got != want {
			t.Errorf("%s: %s, want %s", what, got, want)
		}
	}

	if got := a.channelGroups(t, ada, acme, adaMember); len(got) != 0 {
		t.Fatalf("groups of a new membership = %+v", got)
	}
	created := a.call(t, ada, http.MethodPost, channelGroupsPath(acme, adaMember), object{"name": "  🚀 Release  "})
	release := into[openapi.ChannelGroup](t, created, http.StatusCreated)
	if release.Name != "🚀 Release" || release.Collapsed || release.ConversationIds == nil || len(release.ConversationIds) != 0 {
		t.Fatalf("new group = %+v", release)
	}
	if got, want := created.header.Get("Location"), channelGroupPath(acme, adaMember, release.Id); got != want {
		t.Errorf("Location = %q, want %q", got, want)
	}
	heard()
	// "New group …" in a channel's menu: the channel goes in at once.
	team := a.channelGroup(t, ada, acme, adaMember, object{"name": "☕ Team", "conversationId": general.Id})
	if !slices.Equal(team.ConversationIds, []uuid.UUID{general.Id}) {
		t.Fatalf("group created with a channel = %+v", team)
	}
	heard()
	// Names may repeat.
	again := a.channelGroup(t, ada, acme, adaMember, object{"name": "🚀 Release"})
	heard()
	check("three groups", "🚀 Release: | ☕ Team: general | 🚀 Release:")
	if got := into[openapi.ChannelGroup](t, a.call(t, ada, http.MethodGet, channelGroupPath(acme, adaMember, team.Id), nil), http.StatusOK); got.Name != "☕ Team" || !slices.Equal(got.ConversationIds, []uuid.UUID{general.Id}) {
		t.Errorf("one group = %+v", got)
	}

	// Into a group, at a place counted as the group is without the channel; without one, or beyond the end, last.
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, one.Id, nil)
	heard()
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, two.Id, at(0))
	heard()
	if got := a.putIntoGroup(t, ada, acme, adaMember, release.Id, three.Id, at(1)); layout([]openapi.ChannelGroup{got}, names) != "🚀 Release: two three one" {
		t.Errorf("the answer of the put = %+v", got)
	}
	heard()
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, one.Id, at(0))
	heard()
	check("moved within the group", "🚀 Release: one two three | ☕ Team: general | 🚀 Release:")
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, two.Id, at(9))
	heard()
	check("moved beyond the end", "🚀 Release: one three two | ☕ Team: general | 🚀 Release:")
	// From one group into another: out of the first, which closes up.
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, general.Id, at(1))
	heard()
	check("moved between groups", "🚀 Release: one general three two | ☕ Team: | 🚀 Release:")
	a.putIntoGroup(t, ada, acme, adaMember, again.Id, three.Id, nil)
	heard()
	check("into the other group", "🚀 Release: one general two | ☕ Team: | 🚀 Release: three")
	if n := a.count(t, `select count(*) from channel_group_entries e join channel_groups g on g.space_id = e.space_id and g.id = e.group_id
	                    where e.space_id = $1 and e.position <> (select count(*) from channel_group_entries o
	                        where o.space_id = e.space_id and o.group_id = e.group_id and o.position < e.position)`, acme.Id); n != 0 {
		t.Errorf("%d entries are not numbered 0 to n-1 in their group", n)
	}
	// Where it is already: nobody hears of it.
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, general.Id, at(1))
	a.putIntoGroup(t, ada, acme, adaMember, release.Id, two.Id, nil)
	silent()

	// Rename, collapse, move; only what is named changes.
	renamed := into[openapi.ChannelGroup](t, a.call(t, ada, http.MethodPatch, channelGroupPath(acme, adaMember, team.Id), object{"name": " Team "}), http.StatusOK)
	if renamed.Name != "Team" || renamed.Collapsed {
		t.Errorf("renamed = %+v", renamed)
	}
	heard()
	if got := into[openapi.ChannelGroup](t, a.call(t, ada, http.MethodPatch, channelGroupPath(acme, adaMember, release.Id), object{"collapsed": true}), http.StatusOK); !got.Collapsed || got.Name != "🚀 Release" {
		t.Errorf("collapsed = %+v", got)
	}
	heard()
	a.call(t, ada, http.MethodPatch, channelGroupPath(acme, adaMember, again.Id), object{"position": 0})
	heard()
	check("moved to the front", "🚀 Release: three | 🚀 Release: one general two (collapsed) | Team:")
	a.call(t, ada, http.MethodPatch, channelGroupPath(acme, adaMember, again.Id), object{"position": 99, "name": "Later", "collapsed": true})
	heard()
	check("moved beyond the end", "🚀 Release: one general two (collapsed) | Team: | Later: three (collapsed)")
	for name, body := range map[string]object{
		"nothing":            {},
		"the same name":      {"name": "Later "},
		"the same state":     {"collapsed": true},
		"the same place":     {"position": 2},
		"the same of all":    {"name": "Later", "collapsed": true, "position": 5},
		"null for each kind": {"name": nil, "collapsed": nil, "position": nil},
	} {
		if got := a.call(t, ada, http.MethodPatch, channelGroupPath(acme, adaMember, again.Id), body); got.status != http.StatusOK {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	silent()
	check("after changes without effect", "🚀 Release: one general two (collapsed) | Team: | Later: three (collapsed)")

	// Out of a group: the channel is in none; one that is not in it changes nothing.
	if got := a.call(t, ada, http.MethodDelete, channelGroupChannelPath(acme, adaMember, release.Id, general.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("take out: status %d, body %q", got.status, got.body)
	}
	heard()
	for _, conversation := range []uuid.UUID{general.Id, three.Id} {
		if got := a.call(t, ada, http.MethodDelete, channelGroupChannelPath(acme, adaMember, release.Id, conversation), nil); got.status != http.StatusNoContent {
			t.Errorf("take out what is not in it: status %d, body %q", got.status, got.body)
		}
	}
	silent()
	check("taken out", "🚀 Release: one two (collapsed) | Team: | Later: three (collapsed)")

	// Deleting a group returns its channels to no group; the member stays in them.
	if got := a.call(t, ada, http.MethodDelete, channelGroupPath(acme, adaMember, release.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	heard()
	check("deleted", "Team: | Later: three (collapsed)")
	if n := a.count(t, "select count(*) from channel_group_entries where space_id = $1 and conversation_id = any ($2)", acme.Id, []uuid.UUID{one.Id, two.Id}); n != 0 {
		t.Errorf("%d entries of the deleted group are left", n)
	}
	if n := a.count(t, "select count(*) from conversation_members where space_id = $1 and member_id = $2 and conversation_id = any ($3)", acme.Id, adaMember, []uuid.UUID{one.Id, two.Id}); n != 2 {
		t.Errorf("ada is in %d of the two channels of the deleted group, want both", n)
	}
	if n := a.count(t, "select count(*) from channel_groups where space_id = $1 and member_id = $2 and position <> case id when $3 then 0 else 1 end", acme.Id, adaMember, team.Id); n != 0 {
		t.Errorf("%d groups are not numbered 0 to n-1 after the deletion", n)
	}
	for _, request := range []struct{ method, path string }{
		{http.MethodGet, channelGroupPath(acme, adaMember, release.Id)},
		{http.MethodPatch, channelGroupPath(acme, adaMember, release.Id)},
		{http.MethodDelete, channelGroupPath(acme, adaMember, release.Id)},
		{http.MethodPut, channelGroupChannelPath(acme, adaMember, release.Id, one.Id)},
		{http.MethodDelete, channelGroupChannelPath(acme, adaMember, release.Id, one.Id)},
	} {
		if got := a.call(t, ada, request.method, request.path, object{}); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s %s of a deleted group: status %d, body %q", request.method, request.path, got.status, got.body)
		}
	}
	silent()
}

// Only the member reads and changes their groups: not another member, not an owner or admin, and nobody of
// another membership finds one of them under their own.
func TestTheChannelGroupsOfAMemberAreTheirsAlone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "admin")
	general := a.mainChannel(t, ada, acme)
	adaGroup := a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "Mine", "conversationId": general.Id})
	bobGroup := a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Bobs", "conversationId": general.Id})
	l := a.startRealtime(t)
	adaTab, bobTab, cyTab := l.open(t, ada), l.open(t, bob), l.open(t, cy)

	requests := func(member, group uuid.UUID) map[string]struct {
		method, path string
		body         object
	} {
		return map[string]struct {
			method, path string
			body         object
		}{
			"list":     {http.MethodGet, channelGroupsPath(acme, member), nil},
			"create":   {http.MethodPost, channelGroupsPath(acme, member), object{"name": "Planted"}},
			"get":      {http.MethodGet, channelGroupPath(acme, member, group), nil},
			"rename":   {http.MethodPatch, channelGroupPath(acme, member, group), object{"name": "Taken over"}},
			"delete":   {http.MethodDelete, channelGroupPath(acme, member, group), nil},
			"put":      {http.MethodPut, channelGroupChannelPath(acme, member, group, general.Id), object{"position": 0}},
			"take out": {http.MethodDelete, channelGroupChannelPath(acme, member, group, general.Id), nil},
		}
	}
	before := a.fingerprint(t)
	for _, attempt := range []struct {
		name   string
		who    *person
		member uuid.UUID
		group  uuid.UUID
	}{
		{"a member on the owner's", bob, acme.Membership.MemberId, adaGroup.Id},
		{"the owner on a member's", ada, bobMember.Id, bobGroup.Id},
		{"an admin on a member's", cy, bobMember.Id, bobGroup.Id},
		{"an admin on the owner's", cy, acme.Membership.MemberId, adaGroup.Id},
	} {
		for name, request := range requests(attempt.member, attempt.group) {
			if got := a.call(t, attempt.who, request.method, request.path, request.body); !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s, %s: status %d, body %q", attempt.name, name, got.status, got.body)
			}
		}
	}
	// Somebody else's group under one's own membership is not there.
	for name, request := range requests(bobMember.Id, adaGroup.Id) {
		if name == "list" || name == "create" {
			continue
		}
		if got := a.call(t, bob, request.method, request.path, request.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("bob on ada's group under his membership, %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
	l.quiet(t, adaTab, bobTab, cyTab)
	if got := layout(a.channelGroups(t, bob, acme, bobMember.Id), nil); got != "Bobs: "+general.Id.String() {
		t.Errorf("bob's groups = %s", got)
	}
	if got := a.channelGroups(t, cy, acme, cyMember.Id); len(got) != 0 {
		t.Errorf("cy's groups = %+v", got)
	}
}

// Somebody from another space reaches no group here, not even with their own member and group from there, and a
// group of theirs is not found under a membership here.
func TestChannelGroupsAreClosedToOtherSpaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	adaGroup := a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "Acme", "conversationId": a.mainChannel(t, ada, acme).Id})
	eveGeneral := a.mainChannel(t, eve, globex)
	eveGroup := a.channelGroup(t, eve, globex, globex.Membership.MemberId, object{"name": "Globex", "conversationId": eveGeneral.Id})
	before := a.fingerprint(t)
	for _, member := range []uuid.UUID{acme.Membership.MemberId, globex.Membership.MemberId} {
		for _, group := range []uuid.UUID{adaGroup.Id, eveGroup.Id} {
			for name, request := range map[string]struct {
				method, path string
				body         object
			}{
				"list":     {http.MethodGet, channelGroupsPath(acme, member), nil},
				"create":   {http.MethodPost, channelGroupsPath(acme, member), object{"name": "Planted"}},
				"get":      {http.MethodGet, channelGroupPath(acme, member, group), nil},
				"rename":   {http.MethodPatch, channelGroupPath(acme, member, group), object{"name": "Taken over"}},
				"delete":   {http.MethodDelete, channelGroupPath(acme, member, group), nil},
				"put":      {http.MethodPut, channelGroupChannelPath(acme, member, group, eveGeneral.Id), object{}},
				"take out": {http.MethodDelete, channelGroupChannelPath(acme, member, group, eveGeneral.Id), nil},
			} {
				if got := a.call(t, eve, request.method, request.path, request.body); !got.failed(t, http.StatusNotFound, "not_found") {
					t.Errorf("eve on acme, %s with member %s: status %d, body %q", name, member, got.status, got.body)
				}
			}
		}
	}
	// Ada's own membership in acme with eve's group of globex finds nothing.
	for _, method := range []string{http.MethodGet, http.MethodPatch, http.MethodDelete} {
		if got := a.call(t, ada, method, channelGroupPath(acme, acme.Membership.MemberId, eveGroup.Id), object{"name": "Taken over"}); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("ada, %s on eve's group: status %d, body %q", method, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests from another space changed something in the database")
	}
	if got := layout(a.channelGroups(t, eve, globex, globex.Membership.MemberId), map[uuid.UUID]string{eveGeneral.Id: "general"}); got != "Globex: general" {
		t.Errorf("eve's groups in her own space = %s", got)
	}
}

// Only channels the member belongs to go into a group, archived ones too; names are checked like other names.
func TestAChannelGroupTakesOnlyChannelsOfTheMember(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	group := a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Mine"})
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{acme.Membership.MemberId}}), http.StatusCreated)
	open := a.channel(t, ada, acme, "open", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	gone := a.channel(t, bob, acme, "gone", nil)
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	old := a.channel(t, bob, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}

	before := a.fingerprint(t)
	for name, test := range map[string]struct {
		conversation uuid.UUID
		status       int
		code         string
	}{
		"a direct message":            {direct.Id, http.StatusBadRequest, "invalid_request"},
		"a public channel not joined": {open.Id, http.StatusNotFound, "not_found"},
		"a private channel of others": {secret.Id, http.StatusNotFound, "not_found"},
		"a deleted channel":           {gone.Id, http.StatusNotFound, "not_found"},
		"nothing":                     {uuid.New(), http.StatusNotFound, "not_found"},
	} {
		if got := a.call(t, bob, http.MethodPut, channelGroupChannelPath(acme, bobMember.Id, group.Id, test.conversation), object{}); !got.failed(t, test.status, test.code) {
			t.Errorf("put %s: status %d, body %q", name, got.status, got.body)
		}
		created := a.call(t, bob, http.MethodPost, channelGroupsPath(acme, bobMember.Id), object{"name": "New", "conversationId": test.conversation})
		if !created.failed(t, test.status, test.code) {
			t.Errorf("create with %s: status %d, body %q", name, created.status, created.body)
		}
	}
	for name, test := range map[string]struct {
		body   object
		fields []string
	}{
		"empty":         {object{"name": ""}, []string{"name: required"}},
		"only space":    {object{"name": "   "}, []string{"name: required"}},
		"too long":      {object{"name": strings.Repeat("a", 81)}, []string{"name: too_long"}},
		"too long, too": {object{"name": strings.Repeat("🚀", 81)}, []string{"name: too_long"}},
		"control":       {object{"name": "a\u0007b"}, []string{"name: invalid"}},
	} {
		for _, request := range []struct{ method, path string }{
			{http.MethodPost, channelGroupsPath(acme, bobMember.Id)},
			{http.MethodPatch, channelGroupPath(acme, bobMember.Id, group.Id)},
		} {
			got := a.call(t, bob, request.method, request.path, test.body)
			if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.fields) {
				t.Errorf("%s %s: status %d, fields %v, want %v", request.method, name, got.status, got.fields(t), test.fields)
			}
		}
	}
	for name, request := range map[string]struct {
		method, path string
		body         any
	}{
		"a negative place of a channel": {http.MethodPut, channelGroupChannelPath(acme, bobMember.Id, group.Id, old.Id), object{"position": -1}},
		"a negative place of a group":   {http.MethodPatch, channelGroupPath(acme, bobMember.Id, group.Id), object{"position": -1}},
		"a place that is no number":     {http.MethodPut, channelGroupChannelPath(acme, bobMember.Id, group.Id, old.Id), object{"position": "first"}},
		"a name that is no text":        {http.MethodPost, channelGroupsPath(acme, bobMember.Id), object{"name": 7}},
		"no body":                       {http.MethodPut, channelGroupChannelPath(acme, bobMember.Id, group.Id, old.Id), nil},
	} {
		if got := a.call(t, bob, request.method, request.path, request.body); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}

	// An archived channel is still the member's; a name of 80 characters with an emoji fits.
	if got := a.putIntoGroup(t, bob, acme, bobMember.Id, group.Id, old.Id, nil); !slices.Equal(got.ConversationIds, []uuid.UUID{old.Id}) {
		t.Errorf("group with the archived channel = %+v", got)
	}
	longest := strings.Repeat("a", 79) + "🚀"
	if got := a.channelGroup(t, bob, acme, bobMember.Id, object{"name": longest}); got.Name != longest {
		t.Errorf("longest name = %q", got.Name)
	}
}

func TestAMemberHasAtMost50ChannelGroupsInASpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	for i := range 50 {
		a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": fmt.Sprintf("Group %d", i)})
	}
	if got := a.call(t, ada, http.MethodPost, channelGroupsPath(acme, acme.Membership.MemberId), object{"name": "One more"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("the 51st group: status %d, body %q", got.status, got.body)
	}
	groups := a.channelGroups(t, ada, acme, acme.Membership.MemberId)
	if len(groups) != 50 || groups[0].Name != "Group 0" || groups[49].Name != "Group 49" {
		t.Errorf("%d groups, first %q, last %q", len(groups), groups[0].Name, groups[len(groups)-1].Name)
	}
	// The limit is per member.
	a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Bobs"})
	// A group less makes room for one more, last.
	if got := a.call(t, ada, http.MethodDelete, channelGroupPath(acme, acme.Membership.MemberId, groups[10].Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "One more"})
	if groups := a.channelGroups(t, ada, acme, acme.Membership.MemberId); len(groups) != 50 || groups[49].Name != "One more" {
		t.Errorf("after making room: %d groups, last %q", len(groups), groups[len(groups)-1].Name)
	}
}

// Whatever way the member goes out of a channel, it goes out of their group with them, and coming back does not
// put it there again.
func TestLeavingAChannelTakesItOutOfItsGroup(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	left, removed, deleted, kept := a.channel(t, ada, acme, "left", nil), a.channel(t, ada, acme, "removed", nil),
		a.channel(t, ada, acme, "deleted", nil), a.channel(t, ada, acme, "kept", nil)
	names := map[uuid.UUID]string{left.Id: "left", removed.Id: "removed", deleted.Id: "deleted", kept.Id: "kept"}
	group := a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Mine"})
	for _, channel := range []openapi.Conversation{left, removed, deleted, kept} {
		if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, channel.Id, bobMember.Id), nil); got.status != http.StatusCreated {
			t.Fatalf("join %s: status %d, body %q", names[channel.Id], got.status, got.body)
		}
		a.putIntoGroup(t, bob, acme, bobMember.Id, group.Id, channel.Id, nil)
	}
	// Ada's own group with the channel that bob is removed from stays as it is.
	a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "Adas", "conversationId": removed.Id})

	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, left.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, removed.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, deleted.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := layout(a.channelGroups(t, bob, acme, bobMember.Id), names); got != "Mine: kept" {
		t.Errorf("bob's groups = %s, want only the channel he is still in", got)
	}
	// A deleted channel waits for its purge, which takes its entries along.
	a.sql(t, "delete from conversations where space_id = $1 and id = $2", acme.Id, deleted.Id)
	if n := a.count(t, "select count(*) from channel_group_entries where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 1 {
		t.Errorf("bob has %d entries, want 1", n)
	}
	if got := layout(a.channelGroups(t, ada, acme, acme.Membership.MemberId), names); got != "Adas: removed" {
		t.Errorf("ada's groups = %s", got)
	}

	// Back in the channel, it is in no group, until the member puts it there; a put into the gap the others left
	// counts what is shown.
	if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, left.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join again: status %d, body %q", got.status, got.body)
	}
	if got := layout(a.channelGroups(t, bob, acme, bobMember.Id), names); got != "Mine: kept" {
		t.Errorf("after coming back = %s", got)
	}
	a.putIntoGroup(t, bob, acme, bobMember.Id, group.Id, left.Id, at(0))
	if got := layout(a.channelGroups(t, bob, acme, bobMember.Id), names); got != "Mine: left kept" {
		t.Errorf("after putting it back = %s", got)
	}
}

// The groups belong to the membership like its colors: leaving, being removed and the deletion of the account take
// them away, being deactivated keeps them; a deactivated member is out of the space and changes nothing.
func TestTheChannelGroupsGoWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	members := map[*person]uuid.UUID{}
	for _, who := range []*person{bob, cy, dan} {
		members[who] = a.join(t, ada, acme, who, "member").Id
		a.channelGroup(t, who, acme, members[who], object{"name": "Mine", "conversationId": general.Id})
	}
	groupsOf := func(who *person) int {
		t.Helper()
		return a.count(t, "select count(*) from channel_groups where space_id = $1 and member_id = $2", acme.Id, members[who])
	}

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, members[bob]), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	before := a.fingerprint(t)
	for name, request := range map[string]struct {
		method, path string
		body         object
	}{
		"list":   {http.MethodGet, channelGroupsPath(acme, members[bob]), nil},
		"create": {http.MethodPost, channelGroupsPath(acme, members[bob]), object{"name": "While out"}},
	} {
		if got := a.call(t, bob, request.method, request.path, request.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("deactivated, %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("a deactivated member changed something")
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, members[bob]), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d, body %q", got.status, got.body)
	}
	if got := layout(a.channelGroups(t, bob, acme, members[bob]), nil); got != "Mine: "+general.Id.String() {
		t.Errorf("after being deactivated and back: %s", got)
	}

	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, members[bob]), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, members[cy]), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.deleteAccount(t, dan, dan.email); got.status != http.StatusNoContent {
		t.Fatalf("delete account: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, dan); err != nil {
		t.Fatalf("finish the deletion: %v", err)
	}
	for _, who := range []*person{bob, cy, dan} {
		if n := groupsOf(who); n != 0 {
			t.Errorf("%s keeps %d groups after the membership ended", who.name, n)
		}
	}
	if n := a.count(t, "select count(*) from channel_group_entries where space_id = $1", acme.Id); n != 0 {
		t.Errorf("%d entries are left", n)
	}
	a.join(t, ada, acme, bob, "member")
	if got := a.channelGroups(t, bob, acme, members[bob]); len(got) != 0 {
		t.Errorf("bob came back with groups %+v", got)
	}
}

// The information an account is owed holds its groups in each space, in their order; the export of a space does
// not: they say nothing about the space.
func TestTheAccessRequestHoldsTheChannelGroupsAndTheSpaceExportDoesNot(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	design := a.channel(t, ada, acme, "design", nil)
	later := a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "Zebra later"})
	first := a.channelGroup(t, ada, acme, acme.Membership.MemberId, object{"name": "Alpaca first", "conversationId": design.Id})
	a.putIntoGroup(t, ada, acme, acme.Membership.MemberId, first.Id, general.Id, at(0))
	if got := a.call(t, ada, http.MethodPatch, channelGroupPath(acme, acme.Membership.MemberId, first.Id), object{"position": 0, "collapsed": true}); got.status != http.StatusOK {
		t.Fatalf("move: status %d, body %q", got.status, got.body)
	}
	a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Bobs secret order"})

	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 {
		t.Fatalf("%d spaces in the export", len(export.Spaces))
	}
	want := []openapi.ChannelGroup{
		{Id: first.Id, Name: "Alpaca first", Collapsed: true, ConversationIds: []uuid.UUID{general.Id, design.Id}},
		{Id: later.Id, Name: "Zebra later", ConversationIds: []uuid.UUID{}},
	}
	got := export.Spaces[0].Membership.ChannelGroups
	if len(got) != len(want) {
		t.Fatalf("groups in the export = %+v, want %+v", got, want)
	}
	for i := range want {
		if got[i].Id != want[i].Id || got[i].Name != want[i].Name || got[i].Collapsed != want[i].Collapsed || !slices.Equal(got[i].ConversationIds, want[i].ConversationIds) {
			t.Errorf("group %d in the export = %+v, want %+v", i, got[i], want[i])
		}
	}
	// Without groups, the list is empty, not missing.
	_, raw := exportedWithBody[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if !strings.Contains(string(raw), `"channelGroups":[{`) {
		t.Errorf("bob's export does not hold his group: %s", raw)
	}
	dan := a.person(t, "dan")
	a.join(t, ada, acme, dan, "member")
	if _, raw := exportedWithBody[openapi.AccountExport](t, a, dan, "/api/v1/account/export", "nacho-account"); !strings.Contains(string(raw), `"channelGroups":[]`) {
		t.Errorf("an export without groups does not say so: %s", raw)
	}

	_, raw = exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	for _, name := range []string{"Alpaca first", "Zebra later", "Bobs secret order", "channelGroups"} {
		if strings.Contains(string(raw), name) {
			t.Errorf("the export of the space holds %q", name)
		}
	}
}

// Two tabs that change the groups at the same moment take turns, and none of it waits for leaving a channel or the
// space in a cycle: every request gets an answer of its own, and no two channels share a place.
func TestChangesToChannelGroupsTakeTurnsAndWaitForNobody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	var channels []uuid.UUID
	for _, name := range []string{"one", "two", "three", "four"} {
		channels = append(channels, a.channel(t, ada, acme, name, nil).Id)
	}
	for round := range 8 {
		bobMember := a.join(t, ada, acme, bob, "member")
		for _, channel := range channels {
			if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, channel, bobMember.Id), nil); got.status != http.StatusCreated {
				t.Fatalf("round %d: join: status %d, body %q", round, got.status, got.body)
			}
		}
		group := a.channelGroup(t, bob, acme, bobMember.Id, object{"name": "Mine"})
		race := func(last func() answer) {
			t.Helper()
			answers := make(chan answer, 16)
			var wg sync.WaitGroup
			for _, channel := range channels {
				wg.Go(func() {
					answers <- a.call(t, bob, http.MethodPut, channelGroupChannelPath(acme, bobMember.Id, group.Id, channel), object{"position": 0})
				})
			}
			wg.Go(func() {
				answers <- a.call(t, bob, http.MethodPost, channelGroupsPath(acme, bobMember.Id), object{"name": "Other", "conversationId": channels[0]})
			})
			wg.Go(func() {
				time.Sleep(time.Duration(round) * time.Millisecond)
				answers <- last()
			})
			wg.Wait()
			close(answers)
			for got := range answers {
				// Done before the other change or refused after it: both are answers. A failure of the server is none.
				if got.status >= http.StatusInternalServerError {
					t.Fatalf("round %d: status %d, body %q", round, got.status, got.body)
				}
			}
		}

		race(func() answer {
			return a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, channels[3], bobMember.Id), nil)
		})
		if n := a.count(t, `select count(*) - count(distinct (group_id, position)) from channel_group_entries
		                    where space_id = $1 and member_id = $2`, acme.Id, bobMember.Id); n != 0 {
			t.Fatalf("round %d: %d channels share a place with another", round, n)
		}
		if n := a.count(t, "select count(*) from channel_group_entries where space_id = $1 and member_id = $2 and conversation_id = $3", acme.Id, bobMember.Id, channels[3]); n != 0 {
			t.Fatalf("round %d: the channel bob left is still in a group", round)
		}
		if n := a.count(t, "select count(*) from channel_group_entries where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 3 {
			t.Fatalf("round %d: %d channels in groups, want the 3 bob is still in", round, n)
		}

		race(func() answer { return a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil) })
		if n := a.count(t, "select count(*) from channel_groups where space_id = $1 and member_id = $2", acme.Id, bobMember.Id); n != 0 {
			t.Fatalf("round %d: bob keeps %d groups after he was removed", round, n)
		}
	}
}
