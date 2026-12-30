//go:build integration

package api_test

import (
	"fmt"
	"image/color"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// What x-permission says of an operation, besides the permissions themselves.
const (
	forOwners   = "owner"
	forAll      = "none"
	conditional = "conditional"
)

// closedToMembers are the settings of a space that allows its members nothing in particular, openToMembers those of one
// that allows them everything it can.
var (
	closedToMembers = settingsOfMembers(false)
	openToMembers   = settingsOfMembers(true)
)

func settingsOfMembers(allowed bool) object {
	return object{
		"membersMayInvite": allowed, "membersMayCreateChannels": allowed, "membersMayMentionChannel": allowed,
		"membersMayManageBots": allowed, "membersMayManageGroups": allowed, "membersMayAddEmoji": allowed,
	}
}

// permissionsOf are the permissions the server says who has in the space.
func (a *app) permissionsOf(t *testing.T, who *person, space openapi.Space) []openapi.Permission {
	t.Helper()
	own := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(space), nil), http.StatusOK).Membership
	if own.Permissions == nil {
		t.Fatalf("%s reads no permissions of their own", who.name)
	}
	return *own.Permissions
}

// refreshed is the world with the versions its records have now.
func (a *app) refreshed(t *testing.T, w world) world {
	t.Helper()
	w.space = into[openapi.Space](t, a.call(t, w.owner, http.MethodGet, spacePath(w.space), nil), http.StatusOK)
	w.channel = a.conversation(t, w.owner, w.space, w.channel.Id)
	w.role = unlessGone(t, a.call(t, w.owner, http.MethodGet, rolePath(w.space, w.role.Id), nil), w.role)
	w.subscription = unlessGone(t, a.call(t, w.owner, http.MethodGet, subscriptionPath(w.space, w.bot.Id, w.subscription.Id, ""), nil), w.subscription)
	return w
}

// unlessGone is what an answer has, or what is known of it if another operation has deleted it by now: nothing that is still
// to come is aimed at it then.
func unlessGone[T any](t *testing.T, got answer, known T) T {
	t.Helper()
	if got.status == http.StatusNotFound {
		return known
	}
	return into[T](t, got, http.StatusOK)
}

// takeAll sends every one of operations as who, who may do all of them, and fails the test for each that answers as if they
// might not. What an operation is aimed at has to be there and as who has read it, or the answer says nothing about who
// asks.
func (a *app) takeAll(t *testing.T, w world, who *person, member uuid.UUID, operations []api.Operation) {
	t.Helper()
	inOrder(operations)
	for _, op := range operations {
		header := map[string]string{}
		if op.Method != http.MethodGet {
			header = a.writing()
		}
		// Another operation may have changed it since.
		if w.bodies()[op.ID].header["If-Match"] != "" {
			w = a.refreshed(t, w)
		}
		got := a.send(t, who.client, w, op, w.space.Id, member, header)
		_, missing := nothingThere[op.ID]
		switch {
		case got.status == http.StatusUnauthorized, got.status == http.StatusForbidden && got.errorCode(t) == "forbidden":
			t.Errorf("%s needs %v, but refuses %s, who has that: status %d, body %q", op.ID, op.Permission, who.name, got.status, got.body)
		case got.status == http.StatusNotFound && !missing, got.status == http.StatusPreconditionFailed:
			t.Errorf("%s does not get as far as asking who %s is: status %d, body %q", op.ID, who.name, got.status, got.body)
		}
	}
}

// ofMembers reports whether an operation is one of the members of a space. The platform admins name a space as well, and
// are none of its members (platform_integration_test.go).
func ofMembers(op api.Operation) bool {
	return strings.HasPrefix(op.Path, "/api/v1/spaces/{spaceId}")
}

// meets reports whether somebody with these permissions has what an operation needs that is no conditional one.
func meets(op api.Operation, permissions []openapi.Permission, owner bool) bool {
	if op.Permission.Is(forOwners) {
		return owner
	}
	for _, needed := range op.Permission {
		if !slices.Contains(permissions, openapi.Permission(needed)) {
			return false
		}
	}
	return true
}

// refuses sends every operation of a space that declares a permission, or that it is for owners, as who, if they lack what
// it needs: it is refused with forbidden and changes nothing. It returns how many there were, and the operations who may do.
func (a *app) refuses(t *testing.T, w world, who *person, member uuid.UUID, permissions []openapi.Permission, owner bool) (refused int, allowed []api.Operation) {
	t.Helper()
	w = a.refreshed(t, w)
	before := a.fingerprint(t)
	for _, op := range api.LoadDescription(t).Operations {
		if !ofMembers(op) || op.Permission.Is(forAll) || op.Permission.Is(conditional) {
			continue
		}
		if meets(op, permissions, owner) {
			allowed = append(allowed, op)
			continue
		}
		refused++
		if got := a.send(t, who.client, w, op, w.space.Id, member, a.writing()); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s needs %v, but answers %s, who has %v: status %d, body %q", op.ID, op.Permission, who.name, permissions, got.status, got.body)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Errorf("what %s was refused changed something in the database", who.name)
	}
	return refused, allowed
}

// The matrix of docs/specification.md 3.3 over all operations, as x-permission declares them, for each of the built-in roles:
// the server refuses whoever lacks the permission, whatever the browser shows, and nothing changes; and it does not refuse
// whoever has it. A new operation is covered the moment it enters the description.
func TestEveryOperationAsksForThePermissionItDeclares(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		role     string
		settings object
	}{
		{"an owner", "owner", closedToMembers},
		{"an admin", "admin", closedToMembers},
		{"a member of a space that allows members nothing", "member", closedToMembers},
		{"a member of a space that allows members everything", "member", openToMembers},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			a := newApp(t)
			w := a.world(t)
			who := a.person(t, "sam")
			member := a.join(t, w.owner, w.space, who, tc.role).Id
			a.spaceSettings(t, w.owner, w.space, tc.settings)
			permissions := a.permissionsOf(t, who, w.space)
			refused, may := a.refuses(t, w, who, member, permissions, tc.role == "owner")
			if refused+len(may) < 70 {
				t.Errorf("only %d operations declare a permission; the description lost some or the test does not find them", refused+len(may))
			}
			if tc.role == "owner" && refused > 0 {
				t.Errorf("an owner lacks what %d operations need", refused)
			}
			a.takeAll(t, w, who, member, may)
		})
	}
}

// The same for each permission by itself, which no built-in role tells apart: somebody with a role that allows only this one
// does what needs it and nothing else, and somebody with a role that allows everything but this one is refused exactly
// there. What the space allows everybody with the role Member makes no difference to either.
func TestEveryPermissionOpensWhatDeclaresItAndNothingElse(t *testing.T) {
	t.Parallel()
	for _, permission := range allPermissions() {
		t.Run(string(permission), func(t *testing.T) {
			t.Parallel()
			a := newApp(t)
			w := a.world(t)
			a.spaceSettings(t, w.owner, w.space, openToMembers)
			solo, rest := a.person(t, "solo"), a.person(t, "rest")
			others := allBut(permission)
			soloMember := a.joinWith(t, w.owner, w.space, solo, permission)
			restMember := a.joinWith(t, w.owner, w.space, rest, others...)
			if got := a.permissionsOf(t, solo, w.space); !slices.Equal(got, []openapi.Permission{permission}) {
				t.Fatalf("solo has %v", got)
			}
			if got := a.permissionsOf(t, rest, w.space); !slices.Equal(got, others) {
				t.Fatalf("rest has %v", got)
			}
			a.refuses(t, w, rest, restMember, others, false)
			_, may := a.refuses(t, w, solo, soloMember, []openapi.Permission{permission}, false)
			if len(may) == 0 && !slices.ContainsFunc(dependents, func(tc dependent) bool { return slices.Contains(tc.needs, permission) }) {
				t.Error("nothing needs this permission")
			}
			a.takeAll(t, w, solo, soloMember, may)
		})
	}
}

// Everybody in the space may do what declares no permission, somebody without any as well. Much of it is about what is
// one's own, so who asks is the one who made everything there is and has been an owner until just now.
func TestWhatDeclaresNoPermissionIsForEverybody(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	ada, sam := w.owner, a.person(t, "sam")
	a.join(t, ada, w.space, sam, "owner")
	adaMember := w.space.Membership.MemberId
	w.channelGroup = a.channelGroup(t, ada, w.space, adaMember, object{"name": "Ada's", "conversationId": w.channel.Id}).Id
	into[openapi.Member](t, a.setPicture(t, ada, memberPath(w.space, adaMember)+"/avatar", w.picture), http.StatusOK)
	a.spaceSettings(t, sam, w.space, closedToMembers)
	into[openapi.Member](t, a.call(t, sam, http.MethodPatch, memberPath(w.space, adaMember), object{"role": "member"}), http.StatusOK)
	w.owner = sam
	if got := a.permissionsOf(t, ada, w.space); len(got) != 0 {
		t.Fatalf("ada has %v", got)
	}
	var operations []api.Operation
	for _, op := range api.LoadDescription(t).Operations {
		if ofMembers(op) && op.Permission.Is(forAll) {
			operations = append(operations, op)
		}
	}
	if len(operations) < 50 {
		t.Errorf("only %d operations declare that they need no permission; the description lost some or the test does not find them", len(operations))
	}
	a.takeAll(t, w, ada, adaMember, operations)
}

// aim is a request at an object a case has made for it.
type aim struct {
	method, path string
	body         object
	header       map[string]string
}

func (a *app) take(t *testing.T, who *person, at aim) answer {
	t.Helper()
	if at.body == nil {
		return a.call(t, who, at.method, at.path, nil, at.header)
	}
	return a.call(t, who, at.method, at.path, at.body, at.header)
}

// dependent is an operation whose permission depends on what it is aimed at (x-permission: conditional).
type dependent struct {
	op   string
	what string
	// needs is what it takes aimed at others.
	needs []openapi.Permission
	// others makes something of somebody else and returns the request at it: w.owner has made everything there is.
	others func(t *testing.T, s stage) aim
	// own makes something of who themselves, or something that takes no permission; nil where nothing is one's own.
	own func(t *testing.T, s stage) aim
	// keeping is what it still takes aimed at one's own: whoever made it could then, and may have lost it since.
	keeping []openapi.Permission
}

// stage is where a case plays: who acts is a member of the main channel of the world, and so is the owner.
type stage struct {
	*app
	w      world
	who    *person
	member uuid.UUID
	// n names what the case creates apart from what the others do.
	n string
}

// room is a public channel of the owner with nobody else in it.
func (s stage) room(t *testing.T) openapi.Conversation {
	t.Helper()
	return s.channel(t, s.w.owner, s.w.space, "room-"+s.n, nil)
}

// joined is a channel of the owner that who belongs to; with restricted, only certain people post there, and who is none
// of them.
func (s stage) joined(t *testing.T, restricted bool) openapi.Conversation {
	t.Helper()
	channel := s.room(t)
	s.addTo(t, s.w.owner, s.w.space, channel.Id, s.member)
	if restricted {
		s.restrict(t, s.w.owner, s.w.space, channel.Id, true, true)
	}
	return s.conversation(t, s.w.owner, s.w.space, channel.Id)
}

// somebody is a new member of the space.
func (s stage) somebody(t *testing.T) uuid.UUID {
	t.Helper()
	return s.join(t, s.w.owner, s.w.space, s.person(t, "p"+s.n), "member").Id
}

func inConversation(s stage, conversation uuid.UUID, rest ...string) string {
	return conversationPath(s.w.space, conversation, rest...)
}

func said(text string) object { return object{"clientId": uuid.NewString(), "body": text} }

func later(text string) object {
	body := said(text)
	body["sendAt"] = time.Now().Add(time.Hour)
	return body
}

// posting is a case of an operation that writes into a channel: where only certain people may post, it takes the permission
// to manage channels, in any other channel none.
func posting(op, method string, target func(t *testing.T, s stage, channel openapi.Conversation) (path string, body object, header map[string]string)) dependent {
	at := func(restricted bool) func(t *testing.T, s stage) aim {
		return func(t *testing.T, s stage) aim {
			// What the request is aimed at is there before the channel is restricted.
			channel := s.joined(t, false)
			path, body, header := target(t, s, channel)
			if restricted {
				s.restrict(t, s.w.owner, s.w.space, channel.Id, true, true)
			}
			return aim{method: method, path: path, body: body, header: header}
		}
	}
	return dependent{op: op, what: "where only certain people post", needs: []openapi.Permission{openapi.ChannelsManage}, others: at(true), own: at(false)}
}

// dependents are the cases of every operation that says conditional.
var dependents = []dependent{
	{
		op: "createInvitation", what: "a member", needs: []openapi.Permission{openapi.MembersInvite},
		others: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: spacePath(s.w.space, "/invitations"), body: object{"kind": "link"}}
		},
	},
	{
		op: "createInvitation", what: "a guest", needs: []openapi.Permission{openapi.GuestsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: spacePath(s.w.space, "/invitations"),
				body: object{"kind": "email", "email": s.n + "@example.com", "role": "guest", "channelIds": []uuid.UUID{s.joined(t, false).Id}}}
		},
	},
	{
		op: "updateMember", what: "the status", needs: []openapi.Permission{openapi.MembersManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPatch, path: memberPath(s.w.space, s.somebody(t)), body: object{"status": "deactivated"}}
		},
		own: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodPatch, path: memberPath(s.w.space, s.member), body: object{"displayName": "Named " + s.n}}
		},
	},
	{
		op: "updateMember", what: "a member a guest", needs: []openapi.Permission{openapi.MembersManage, openapi.GuestsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPatch, path: memberPath(s.w.space, s.somebody(t)), body: object{"role": "guest"}}
		},
	},
	{
		op: "updateGroup", needs: []openapi.Permission{openapi.GroupsManage},
		others: func(t *testing.T, s stage) aim { return s.changedGroup(t, s.w.owner) },
		own:    func(t *testing.T, s stage) aim { return s.changedGroup(t, s.who) }, keeping: []openapi.Permission{openapi.GroupsCreate},
	},
	{
		op: "deleteGroup", needs: []openapi.Permission{openapi.GroupsManage},
		others: func(t *testing.T, s stage) aim { return s.atGroup(t, s.w.owner, http.MethodDelete) },
		own:    func(t *testing.T, s stage) aim { return s.atGroup(t, s.who, http.MethodDelete) }, keeping: []openapi.Permission{openapi.GroupsCreate},
	},
	{
		op: "putGroupMember", needs: []openapi.Permission{openapi.GroupsManage},
		others: func(t *testing.T, s stage) aim {
			return s.atGroup(t, s.w.owner, http.MethodPut, "/members/", s.w.member.String())
		},
		own: func(t *testing.T, s stage) aim {
			return s.atGroup(t, s.who, http.MethodPut, "/members/", s.w.member.String())
		},
		keeping: []openapi.Permission{openapi.GroupsCreate},
	},
	{
		op: "deleteGroupMember", needs: []openapi.Permission{openapi.GroupsManage},
		others: func(t *testing.T, s stage) aim { return s.outOfGroup(t, s.w.owner) },
		own:    func(t *testing.T, s stage) aim { return s.outOfGroup(t, s.who) }, keeping: []openapi.Permission{openapi.GroupsCreate},
	},
	{
		op: "deleteCustomEmoji", needs: []openapi.Permission{openapi.EmojiManage},
		others: func(t *testing.T, s stage) aim { return s.atEmoji(t, s.w.owner) },
		own:    func(t *testing.T, s stage) aim { return s.atEmoji(t, s.who) },
	},
	{
		op: "updateConversation", what: "the name", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return changedChannel(s, s.joined(t, false), object{"name": "renamed-" + s.n})
		},
		own: func(t *testing.T, s stage) aim {
			return changedChannel(s, s.channel(t, s.who, s.w.space, "own-"+s.n, nil), object{"name": "renamed-" + s.n})
		},
	},
	{
		op: "updateConversation", what: "the topic from outside", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim { return changedChannel(s, s.room(t), object{"topic": "new"}) },
		own:    func(t *testing.T, s stage) aim { return changedChannel(s, s.joined(t, false), object{"topic": "new"}) },
	},
	{
		// Also a channel one created oneself: the archive is for everybody in it.
		op: "updateConversation", what: "the archive", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return changedChannel(s, s.joined(t, false), object{"archived": true})
		},
	},
	{
		op: "updateConversation", what: "who may post", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return changedChannel(s, s.joined(t, false), object{"postingRestricted": true})
		},
		own: func(t *testing.T, s stage) aim {
			return changedChannel(s, s.channel(t, s.who, s.w.space, "own-"+s.n, nil), object{"postingRestricted": true})
		},
	},
	{
		op: "addConversationMembers", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: inConversation(s, s.room(t).Id, "/members"), body: object{"groupId": s.w.group.Id}}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: inConversation(s, s.joined(t, false).Id, "/members"), body: object{"groupId": s.w.group.Id}}
		},
	},
	{
		op: "putConversationMember", what: "a member from outside", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPut, path: conversationMemberPath(s.w.space, s.room(t).Id, s.w.member)}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPut, path: conversationMemberPath(s.w.space, s.joined(t, false).Id, s.w.member)}
		},
	},
	{
		op: "putConversationMember", what: "a guest", needs: []openapi.Permission{openapi.GuestsManage},
		others: func(t *testing.T, s stage) aim {
			gil := s.guest(t, s.w.owner, s.w.space, s.person(t, "g"+s.n), s.channel(t, s.w.owner, s.w.space, "first-"+s.n, nil).Id)
			return aim{method: http.MethodPut, path: conversationMemberPath(s.w.space, s.joined(t, false).Id, gil.Id)}
		},
		// Oneself into a public channel.
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPut, path: conversationMemberPath(s.w.space, s.room(t).Id, s.member)}
		},
	},
	{
		op: "deleteConversationMember", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			channel := s.joined(t, false)
			s.addTo(t, s.w.owner, s.w.space, channel.Id, s.w.member)
			return aim{method: http.MethodDelete, path: conversationMemberPath(s.w.space, channel.Id, s.w.member)}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodDelete, path: conversationMemberPath(s.w.space, s.joined(t, false).Id, s.member)}
		},
	},
	{
		op: "putChannelPoster", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPut, path: posterPath(s.w.space, s.joined(t, true).Id, s.member)}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPut, path: posterPath(s.w.space, s.channel(t, s.who, s.w.space, "own-"+s.n, nil).Id, s.member)}
		},
	},
	{
		op: "deleteChannelPoster", needs: []openapi.Permission{openapi.ChannelsManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodDelete, path: posterPath(s.w.space, s.joined(t, true).Id, s.member)}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodDelete, path: posterPath(s.w.space, s.channel(t, s.who, s.w.space, "own-"+s.n, nil).Id, s.member)}
		},
	},

	posting("createMessage", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/messages"), said("planted"), nil
	}),
	posting("createReply", http.MethodPost, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		root := s.say(t, s.w.owner, s.w.space, channel.Id, "news")
		return inConversation(s, channel.Id, "/messages/", root.Id.String(), "/replies"), said("planted"), nil
	}),
	posting("createScheduledMessage", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/scheduled-messages"), later("planted"), nil
	}),
	posting("runCommand", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/commands"), object{"clientId": uuid.NewString(), "text": "/me planted"}, nil
	}),
	posting("createFile", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/files"), object{"name": "planted.txt", "size": 7}, nil
	}),
	posting("startCall", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/calls"), nil, nil
	}),
	posting("createWorkflowRun", http.MethodPost, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		s.addTo(t, s.w.owner, s.w.space, channel.Id, s.w.bot.Id)
		workflow := s.running(t, s.w.owner, s.w.space, channel.Id, "Flow "+s.n, object{"botId": s.w.bot.Id})
		return inConversation(s, channel.Id, "/workflow-runs"), object{"workflowId": workflow.Id, "clientId": uuid.NewString()}, nil
	}),
	posting("putPin", http.MethodPut, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return pinPath(s.w.space, channel.Id, s.say(t, s.w.owner, s.w.space, channel.Id, "news").Id), nil, nil
	}),
	posting("deletePin", http.MethodDelete, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return pinPath(s.w.space, channel.Id, s.say(t, s.w.owner, s.w.space, channel.Id, "news").Id), nil, nil
	}),
	posting("createConversationLink", http.MethodPost, func(_ *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return inConversation(s, channel.Id, "/links"), object{"title": "Planted", "url": "https://planted.example.com"}, nil
	}),
	posting("updateConversationLink", http.MethodPatch, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		link := s.newLink(t, channel)
		return linkPath(s.w.space, channel.Id, link.Id), object{"title": "Taken over"}, ifMatch(link.Etag)
	}),
	posting("deleteConversationLink", http.MethodDelete, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return linkPath(s.w.space, channel.Id, s.newLink(t, channel).Id), nil, nil
	}),
	posting("putConversationLinkPosition", http.MethodPut, func(t *testing.T, s stage, channel openapi.Conversation) (string, object, map[string]string) {
		return linkPath(s.w.space, channel.Id, s.newLink(t, channel).Id, "/position"), object{"position": 0}, nil
	}),

	{
		op: "createMessage", what: "to everybody", needs: []openapi.Permission{openapi.ChannelsMentionAll},
		others: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: inConversation(s, s.w.channel.Id, "/messages"), body: said("<@channel> planted")}
		},
	},
	{
		op: "createReply", what: "to everybody", needs: []openapi.Permission{openapi.ChannelsMentionAll},
		others: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: messagePath(s.w.space, s.w.channel.Id, s.w.message) + "/replies", body: said("<@here> planted")}
		},
	},
	{
		op: "updateMessage", what: "to everybody", needs: []openapi.Permission{openapi.ChannelsMentionAll},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPatch, path: messagePath(s.w.space, s.w.channel.Id, s.say(t, s.who, s.w.space, s.w.channel.Id, "mine").Id),
				body: object{"body": "<@channel> rewritten"}}
		},
		own: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodPatch, path: messagePath(s.w.space, s.w.channel.Id, s.say(t, s.who, s.w.space, s.w.channel.Id, "mine").Id),
				body: object{"body": "rewritten"}}
		},
	},
	{
		op: "createScheduledMessage", what: "to everybody", needs: []openapi.Permission{openapi.ChannelsMentionAll},
		others: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodPost, path: inConversation(s, s.w.channel.Id, "/scheduled-messages"), body: later("<@channel> planted")}
		},
	},
	{
		op: "updateScheduledMessage", what: "to everybody", needs: []openapi.Permission{openapi.ChannelsMentionAll},
		others: func(t *testing.T, s stage) aim { return s.rescheduled(t, "<@channel> rewritten") },
		own:    func(t *testing.T, s stage) aim { return s.rescheduled(t, "rewritten") },
	},
	{
		op: "deleteMessage", needs: []openapi.Permission{openapi.MessagesModerate},
		others: func(t *testing.T, s stage) aim { return s.atMessage(t, s.w.owner) },
		own:    func(t *testing.T, s stage) aim { return s.atMessage(t, s.who) },
	},
	{
		op: "deleteFile", needs: []openapi.Permission{openapi.MessagesModerate},
		others: func(t *testing.T, s stage) aim { return s.atFile(t, s.w.owner) },
		own:    func(t *testing.T, s stage) aim { return s.atFile(t, s.who) },
	},
	{
		// Last: whoever acts leaves the space with their own.
		op: "deleteMember", needs: []openapi.Permission{openapi.MembersManage},
		others: func(t *testing.T, s stage) aim {
			return aim{method: http.MethodDelete, path: memberPath(s.w.space, s.somebody(t))}
		},
		own: func(_ *testing.T, s stage) aim {
			return aim{method: http.MethodDelete, path: memberPath(s.w.space, s.member)}
		},
	},
}

func (s stage) atGroup(t *testing.T, creator *person, method string, rest ...string) aim {
	t.Helper()
	return aim{method: method, path: groupPath(s.w.space, s.group(t, creator, s.w.space, "g-"+s.n, nil).Id, rest...)}
}

func (s stage) changedGroup(t *testing.T, creator *person) aim {
	t.Helper()
	group := s.group(t, creator, s.w.space, "g-"+s.n, nil)
	return aim{method: http.MethodPatch, path: groupPath(s.w.space, group.Id), body: object{"name": "Taken over"}, header: ifMatch(group.Etag)}
}

func (s stage) outOfGroup(t *testing.T, creator *person) aim {
	t.Helper()
	group := s.group(t, creator, s.w.space, "g-"+s.n, nil)
	s.addToGroup(t, creator, s.w.space, group.Id, s.w.member)
	return aim{method: http.MethodDelete, path: groupPath(s.w.space, group.Id, "/members/", s.w.member.String())}
}

func (s stage) atEmoji(t *testing.T, creator *person) aim {
	t.Helper()
	emoji := s.customEmoji(t, creator, s.w.space, "e-"+s.n, asPNG(t, plain(16, 16, color.NRGBA{G: 200, A: 255})))
	return aim{method: http.MethodDelete, path: spacePath(s.w.space, "/emoji/", emoji.Id.String())}
}

func (s stage) newLink(t *testing.T, channel openapi.Conversation) openapi.ConversationLink {
	t.Helper()
	return s.addLink(t, s.w.owner, s.w.space, channel.Id, object{"title": "Plan", "url": "https://plan.example.com"})
}

func (s stage) atMessage(t *testing.T, author *person) aim {
	t.Helper()
	return aim{method: http.MethodDelete, path: messagePath(s.w.space, s.w.channel.Id, s.say(t, author, s.w.space, s.w.channel.Id, "a word").Id)}
}

func (s stage) atFile(t *testing.T, author *person) aim {
	t.Helper()
	file := s.upload(t, author, s.w.space, s.w.channel.Id, "f-"+s.n+".txt", []byte("a file"))
	s.sayWith(t, author, s.w.space, s.w.channel.Id, "with a file", file.Id)
	return aim{method: http.MethodDelete, path: filePath(s.w.space, file.Id)}
}

func (s stage) rescheduled(t *testing.T, text string) aim {
	t.Helper()
	scheduled := s.schedule(t, s.who, s.w.space, s.w.channel.Id, object{"body": "later"})
	return aim{method: http.MethodPatch, path: scheduledPath(s.w.space, "/", scheduled.Id.String()), body: object{"body": text}, header: ifMatch(scheduled.Etag)}
}

func changedChannel(s stage, channel openapi.Conversation, body object) aim {
	return aim{method: http.MethodPatch, path: conversationPath(s.w.space, channel.Id), body: body, header: ifMatch(channel.Etag)}
}

// Every operation that says conditional has its cases, so a new one is decided when it enters the description.
func TestEveryConditionalOperationHasACase(t *testing.T) {
	t.Parallel()
	cases := map[string]bool{}
	for _, tc := range dependents {
		cases[tc.op] = true
	}
	for _, op := range api.LoadDescription(t).Operations {
		if op.Permission.Is(conditional) != cases[op.ID] {
			t.Errorf("%s has x-permission %v, a case that depends on what it is aimed at = %t", op.ID, op.Permission, cases[op.ID])
		}
	}
}

// refusedFor reports whether an answer refuses somebody for what they lack.
func refusedFor(t *testing.T, got answer) bool {
	t.Helper()
	return got.failed(t, http.StatusForbidden, "forbidden") || got.failed(t, http.StatusForbidden, "posting_restricted")
}

// What depends on the object takes the permission aimed at somebody else's and none at one's own: a member of a space that
// allows its members everything it can, and an admin.
func TestWhatDependsOnTheObjectAsksForThePermissionOnlyForOthers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	sam, lou := a.person(t, "sam"), a.person(t, "lou")
	samMember := a.join(t, w.owner, w.space, sam, "admin").Id
	louMember := a.join(t, w.owner, w.space, lou, "member").Id
	settings := settingsOfMembers(true)
	// What members have in this space is not what the cases ask for.
	settings["membersMayInvite"], settings["membersMayMentionChannel"] = false, false
	a.spaceSettings(t, w.owner, w.space, settings)
	w = a.refreshed(t, w)
	for i, tc := range dependents {
		name := strings.TrimSpace(tc.op + " " + tc.what)
		play := stage{app: a, w: w, n: "c" + string(rune('a'+i/26)) + string(rune('a'+i%26))}

		play.who, play.member = lou, louMember
		others := tc.others(t, play)
		before := a.fingerprint(t)
		if got := a.take(t, lou, others); !refusedFor(t, got) {
			t.Errorf("%s by somebody without %v: status %d, body %q", name, tc.needs, got.status, got.body)
		}
		if a.fingerprint(t) != before {
			t.Errorf("%s by somebody without %v changed something in the database", name, tc.needs)
		}
		if tc.own != nil {
			play.n += "o"
			if got := a.take(t, lou, tc.own(t, play)); got.status >= 300 {
				t.Errorf("%s aimed at one's own: status %d, body %q", name, got.status, got.body)
			}
		}

		play.who, play.member = sam, samMember
		play.n += "x"
		if got := a.take(t, sam, tc.others(t, play)); got.status >= 300 {
			t.Errorf("%s by somebody with %v: status %d, body %q", name, tc.needs, got.status, got.body)
		}
	}
}

// The same for each permission by itself, in a space that allows its members everything: a role that allows only what a case
// needs is enough, one that allows everything but one of these is not, and one that allows nothing any more is for what is
// one's own, except where the case says what it still takes.
func TestWhatDependsOnTheObjectNeedsExactlyWhatItsCaseSays(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	a.spaceSettings(t, w.owner, w.space, openToMembers)
	w = a.refreshed(t, w)
	type somebody struct {
		*person
		member uuid.UUID
	}
	// ira makes what is one's own, and has lost everything by the time it is about that.
	ira := a.person(t, "ira")
	makerMember := a.joinWith(t, w.owner, w.space, ira, allPermissions()...)
	a.addTo(t, w.owner, w.space, w.channel.Id, makerMember)
	known := map[string]somebody{}
	with := func(permissions ...openapi.Permission) somebody {
		key := fmt.Sprint(permissions)
		if _, ok := known[key]; !ok {
			who := a.person(t, "q"+strconv.Itoa(len(known)))
			known[key] = somebody{person: who, member: a.joinWith(t, w.owner, w.space, who, permissions...)}
			a.addTo(t, w.owner, w.space, w.channel.Id, known[key].member)
		}
		return known[key]
	}
	for i, tc := range dependents {
		name := strings.TrimSpace(tc.op + " " + tc.what)
		play := stage{app: a, w: w, n: "d" + string(rune('a'+i/26)) + string(rune('a'+i%26))}
		as := func(who somebody, suffix string) stage {
			next := play
			next.who, next.member, next.n = who.person, who.member, play.n+suffix
			return next
		}
		for j, needed := range tc.needs {
			who := with(allBut(needed)...)
			others := tc.others(t, as(who, "l"+strconv.Itoa(j)))
			before := a.fingerprint(t)
			if got := a.take(t, who.person, others); !refusedFor(t, got) {
				t.Errorf("%s by somebody with everything but %s: status %d, body %q", name, needed, got.status, got.body)
			}
			if a.fingerprint(t) != before {
				t.Errorf("%s by somebody with everything but %s changed something in the database", name, needed)
			}
		}
		who := with(tc.needs...)
		if got := a.take(t, who.person, tc.others(t, as(who, "h"))); got.status >= 300 {
			t.Errorf("%s by somebody with only %v: status %d, body %q", name, tc.needs, got.status, got.body)
		}
		if tc.own == nil {
			continue
		}
		maker := a.member(t, w.owner, w.space, makerMember)
		a.allow(t, w.owner, w.space, maker.CustomRole.Id, allPermissions()...)
		own := tc.own(t, as(somebody{person: ira, member: makerMember}, "o"))
		a.allow(t, w.owner, w.space, maker.CustomRole.Id)
		if len(tc.keeping) > 0 {
			if got := a.take(t, ira, own); !refusedFor(t, got) {
				t.Errorf("%s aimed at one's own, by somebody who has lost %v: status %d, body %q", name, tc.keeping, got.status, got.body)
			}
			a.allow(t, w.owner, w.space, maker.CustomRole.Id, tc.keeping...)
		}
		if got := a.take(t, ira, own); got.status >= 300 {
			t.Errorf("%s aimed at one's own, by somebody with only %v: status %d, body %q", name, tc.keeping, got.status, got.body)
		}
	}
}
