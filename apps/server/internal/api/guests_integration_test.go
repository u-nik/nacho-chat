//go:build integration

package api_test

import (
	"context"
	"image/color"
	"io"
	"net/http"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// inviteGuest invites an address as a guest into the channels; more adds to or replaces what is sent.
func (a *app) inviteGuest(t *testing.T, inviter *person, space openapi.Space, email string, channels []uuid.UUID, more object) answer {
	t.Helper()
	body := object{"kind": "email", "email": email, "role": "guest", "channelIds": channels}
	for key, value := range more {
		body[key] = value
	}
	return a.call(t, inviter, http.MethodPost, spacePath(space, "/invitations"), body)
}

// acceptAsAccount accepts an invitation to the address of who, the way the space switcher does.
func (a *app) acceptAsAccount(t *testing.T, who *person, invitation uuid.UUID) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, "/api/v1/account/invitations/"+invitation.String()+"/acceptance", nil)
}

// guest makes who a guest of the space through an invitation by e-mail into the channels.
func (a *app) guest(t *testing.T, inviter *person, space openapi.Space, who *person, channels ...uuid.UUID) openapi.Member {
	t.Helper()
	invitation := into[openapi.Invitation](t, a.inviteGuest(t, inviter, space, who.email, channels, nil), http.StatusCreated)
	return into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, who, invitation.Id), http.StatusCreated).Member
}

// putInto puts member into a channel as who and returns the answer, whatever it is.
func (a *app) putInto(t *testing.T, who *person, space openapi.Space, conversation, member uuid.UUID) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, conversationMemberPath(space, conversation, member), nil)
}

// defaultChannel creates a channel that whoever joins the space joins as well.
func (a *app) defaultChannel(t *testing.T, who *person, space openapi.Space, name string) openapi.Conversation {
	t.Helper()
	created := a.channel(t, who, space, name, nil)
	if got := a.patchChannel(t, who, space, created, object{"default": true}); got.status != http.StatusOK {
		t.Fatalf("make %s a default channel: status %d, body %q", name, got.status, got.body)
	}
	return a.conversation(t, who, space, created.Id)
}

func conversationIDs(conversations []openapi.Conversation) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(conversations))
	for _, conversation := range conversations {
		ids = append(ids, conversation.Id)
	}
	return ids
}

func memberIDs(members []openapi.Member) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(members))
	for _, member := range members {
		ids = append(ids, member.Id)
	}
	return ids
}

func sameIDs(got, want []uuid.UUID) bool {
	sorted := func(ids []uuid.UUID) []string {
		out := make([]string, 0, len(ids))
		for _, id := range ids {
			out = append(out, id.String())
		}
		sort.Strings(out)
		return out
	}
	return slices.Equal(sorted(got), sorted(want))
}

// guestWorld is the world of the isolation tests with a guest in it, who belongs to one channel only.
type guestWorld struct {
	world
	ada, kim, gil *person
	adaMember     uuid.UUID
	kimMember     uuid.UUID
	gilMember     uuid.UUID
	// shared is the public channel of ada, kim and the guest gil; said is a message of ada there that
	// mentions everybody and somebody the guest does not see, file a file sent there.
	shared openapi.Conversation
	said   openapi.Message
	file   uuid.UUID
	// backroom is a public channel of ada and mia, vault a private one of ada; planned was said in the
	// backroom, locked in the vault, each with a file of its own (plan, code).
	backroom, vault openapi.Conversation
	planned, locked uuid.UUID
	plan, code      uuid.UUID
	// secrets are the names of what the guest does not see: nothing they read may carry one.
	secrets []string
}

func (a *app) guestWorld(t *testing.T) guestWorld {
	t.Helper()
	w := a.world(t)
	ada := w.owner
	kim, gil := a.person(t, "kim"), a.person(t, "gil")
	adaMember := w.space.Membership.MemberId
	// Kim has a role of the space that allows what members may: what the guest is compared with, and what they do not see.
	kimMember := a.joinWith(t, ada, w.space, kim, a.roles(t, ada, w.space).BuiltIn[2].Permissions...)

	backroom := a.channel(t, ada, w.space, "backroom", nil)
	if got := a.putInto(t, ada, w.space, backroom.Id, w.member); got.status != http.StatusCreated {
		t.Fatalf("add mia to the backroom: status %d, body %q", got.status, got.body)
	}
	planned := a.say(t, ada, w.space, backroom.Id, "the backroom plan")
	plan := a.upload(t, ada, w.space, backroom.Id, "plan.txt", []byte("for the backroom"))
	a.sayWith(t, ada, w.space, backroom.Id, "the plan as a file", plan.Id)
	vault := a.channel(t, ada, w.space, "vault", object{"private": true})
	locked := a.say(t, ada, w.space, vault.Id, "the vault code")
	code := a.upload(t, ada, w.space, vault.Id, "code.txt", []byte("for the vault"))
	a.sayWith(t, ada, w.space, vault.Id, "the code as a file", code.Id)
	shared := a.channel(t, ada, w.space, "shared", nil)
	if got := a.putInto(t, ada, w.space, shared.Id, kimMember); got.status != http.StatusCreated {
		t.Fatalf("add kim to the shared channel: status %d, body %q", got.status, got.body)
	}
	gilMember := a.guest(t, ada, w.space, gil, shared.Id).Id

	said := a.say(t, ada, w.space, shared.Id, "hello <@"+gilMember.String()+"> and <@"+kimMember.String()+">, ask <@"+
		w.member.String()+"> about <#"+backroom.Id.String()+"> and <#"+vault.Id.String()+">")
	file := a.upload(t, ada, w.space, shared.Id, "agenda.txt", []byte("for the guest too"))
	a.sayWith(t, ada, w.space, shared.Id, "the agenda", file.Id)
	// Both are told about the message, as worker would have done it.
	a.sql(t, `insert into notifications (space_id, member_id, message_id, conversation_id, kind, seq)
	          select $1, unnest($2::uuid[]), $3, $4, 'mention', $5`,
		w.space.Id, []uuid.UUID{gilMember, kimMember}, said.Id, shared.Id, said.Seq)
	a.setPicture(t, ada, "/api/v1/account/avatar", asPNG(t, plain(32, 32, color.NRGBA{B: 200, A: 255})))

	main := a.mainChannel(t, ada, w.space)
	w.space = into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(w.space), nil), http.StatusOK)
	return guestWorld{
		world: w, ada: ada, kim: kim, gil: gil, adaMember: adaMember, kimMember: kimMember, gilMember: gilMember,
		shared: a.conversation(t, ada, w.space, shared.Id), said: said, file: file.Id,
		backroom: a.conversation(t, ada, w.space, backroom.Id), vault: a.conversation(t, ada, w.space, vault.Id), planned: planned.Id,
		locked: locked.Id, plan: plan.Id, code: code.Id,
		// The space's group, its bot, its own command, its workflow and a member's own channel group are among them:
		// what the space has built for itself is not a guest's to see (docs/specification.md 3.3).
		secrets: []string{
			"Mia", "backroom", "vault", main.Name, "the backroom plan", "the vault code", "plan.txt", "code.txt", "see the notes", "please confirm", "notes.txt", "invited@example.com",
			"crew", "Crew", "Deploy", "deploy", "Standup", "Mine", "Role of kim", "Moderator",
		},
	}
}

// aimed is the world with the targets of the paths set to what is given.
func (g guestWorld) aimed(conversation openapi.Conversation, message, file, member uuid.UUID) world {
	w := g.world
	w.channel, w.message, w.asking, w.file, w.member = conversation, message, message, file, member
	return w
}

// leaks returns the secrets a body carries.
func (g guestWorld) leaks(body []byte) []string {
	var found []string
	for _, secret := range g.secrets {
		if strings.Contains(string(body), secret) {
			found = append(found, secret)
		}
	}
	return found
}

// The matrix of docs/specification.md 3.3, for every operation the description has under /spaces/{spaceId}
// and as x-guest declares it. Aimed at what the guest does not see, an operation answers the guest exactly
// as for something that does not exist. One that is forbidden to guests is refused for what the guest is,
// even in their own channel. Every other one answers the guest as it answers a member in the same place.
// Nothing a guest reads carries the name of a channel or member outside their conversations, and nothing
// a guest is refused changes anything. A new operation is covered the moment it enters the description.
func TestAGuestSeesOnlyWhatTheyBelongTo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	gil, kim := g.gil, g.kim
	operations := api.LoadDescription(t).Operations
	visible := g.aimed(g.shared, g.said.Id, g.file, g.adaMember)
	missing := func(w world, conversation, member bool) world {
		if conversation {
			w.channel.Id, w.message, w.asking, w.file = uuid.New(), uuid.New(), uuid.New(), uuid.New()
		}
		if member {
			w.member = uuid.New()
		}
		return w
	}
	main := a.conversation(t, g.ada, g.space, g.channel.Id)
	// The targets exist: whoever belongs where they are reads them.
	for _, file := range []uuid.UUID{g.world.file, g.plan, g.code} {
		if got := a.call(t, g.ada, http.MethodGet, filePath(g.space, file), nil); got.status != http.StatusOK {
			t.Fatalf("ada reads the file %s: status %d, body %q", file, got.status, got.body)
		}
	}
	hidden := []struct {
		name               string
		aimed              world
		conversation, user bool
	}{
		{"the main channel, which has no guests", g.aimed(main, g.message, g.world.file, g.adaMember), true, false},
		{"a public channel the guest is not in", g.aimed(g.backroom, g.planned, g.plan, g.adaMember), true, false},
		// Each channel with a message of its own: what answers is the channel the guest does not see, not a message
		// that belongs elsewhere.
		{"a private channel", g.aimed(g.vault, g.locked, g.code, g.adaMember), true, false},
		{"a member the guest shares no conversation with", g.aimed(g.shared, g.said.Id, g.file, g.member), false, true},
	}
	targets := func(op api.Operation) (conversation, member bool) {
		conversation = strings.Contains(op.Path, "{conversationId}") || strings.Contains(op.Path, "{messageId}") || strings.Contains(op.Path, "{fileId}")
		member = strings.Contains(op.Path, "{memberId}") || op.ID == "openDirectConversation"
		return conversation, member
	}
	header := func(op api.Operation) map[string]string {
		if op.Method == http.MethodGet {
			return map[string]string{}
		}
		return a.writing()
	}
	read := func(op api.Operation, got answer) {
		t.Helper()
		if leaked := g.leaks(got.body); len(leaked) > 0 {
			t.Errorf("%s tells the guest of %v: %q", op.ID, leaked, got.body)
		}
	}

	before := a.fingerprint(t)
	covered := 0
	for _, op := range operations {
		if !strings.Contains(op.Path, "{spaceId}") {
			continue
		}
		covered++
		// Aimed at what the guest does not see, whatever x-guest says: the same answer as for nothing.
		conversation, member := targets(op)
		for _, target := range hidden {
			if (target.conversation && !conversation) || (target.user && !member) {
				continue
			}
			nothing := missing(target.aimed, target.conversation, target.user)
			want := a.send(t, gil.client, nothing, op, g.space.Id, nothing.member, header(op))
			got := a.send(t, gil.client, target.aimed, op, g.space.Id, target.aimed.member, header(op))
			read(op, got)
			if got.status != want.status || withoutRequestID(t, got.body) != withoutRequestID(t, want.body) {
				t.Errorf("%s aimed at %s answers the guest %d %q, aimed at nothing %d %q", op.ID, target.name, got.status, got.body, want.status, want.body)
			}
		}
		if op.Guest != "forbidden" {
			continue
		}
		// Forbidden to guests: refused for what the guest is, in their own channel and at whom they see.
		got := a.send(t, gil.client, visible, op, g.space.Id, g.adaMember, header(op))
		read(op, got)
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s is forbidden to guests, but answers the guest %d %q", op.ID, got.status, got.body)
		}
	}
	if covered < 50 {
		t.Errorf("only %d operations are bound to a space; the description lost some or the test does not find them", covered)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests the guest was refused or aimed at what they do not see changed something in the database")
	}

	// Allowed and filtered: the guest gets the answer a member gets in the same place, writing ones last,
	// those that delete at the very end. A call runs in the shared channel already: starting one answers both with
	// it, as putting in somebody who is in already answers both the same.
	a.startCall(t, kim, g.space, g.shared.Id)
	ordered := slices.Clone(operations)
	rank := func(op api.Operation) int {
		switch op.Method {
		case http.MethodGet:
			return 0
		case http.MethodDelete:
			return 2
		default:
			return 1
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool { return rank(ordered[i]) < rank(ordered[j]) })
	for _, op := range ordered {
		if !strings.Contains(op.Path, "{spaceId}") || op.Guest == "forbidden" {
			continue
		}
		member := a.send(t, kim.client, visible, op, g.space.Id, g.adaMember, header(op))
		got := a.send(t, gil.client, visible, op, g.space.Id, g.adaMember, header(op))
		read(op, got)
		if got.status != member.status || (got.status >= 400 && got.errorCode(t) != member.errorCode(t)) {
			t.Errorf("%s answers the guest %d %q, a member in the same place %d %q", op.ID, got.status, got.body, member.status, member.body)
		}
	}
}

// What the filtered operations leave out, one by one: the guest finds only who and what they share a
// conversation with, by list, search, suggestion, mention and notification.
func TestAGuestFindsNobodyAndNothingOutsideTheirConversations(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	gil := g.gil

	members := into[openapi.MemberList](t, a.call(t, gil, http.MethodGet, spacePath(g.space, "/members"), nil), http.StatusOK).Items
	if want := []uuid.UUID{g.adaMember, g.kimMember, g.gilMember}; !sameIDs(memberIDs(members), want) {
		t.Errorf("the guest lists the members %v, want those of the shared channel %v", names(members), want)
	}
	for _, query := range []string{"mi", "Mia"} {
		found := into[openapi.MemberList](t, a.call(t, gil, http.MethodGet, spacePath(g.space, "/members?query="+query), nil), http.StatusOK).Items
		if len(found) != 0 {
			t.Errorf("the guest searching for %q finds %v", query, names(found))
		}
	}
	// What the others see of the guest: a guest, as such, everywhere.
	for _, member := range a.members(t, g.ada, g.space) {
		if (member.Role == openapi.RoleGuest) != (member.Id == g.gilMember) {
			t.Errorf("%s has the role %s", member.Name, member.Role)
		}
	}
	guests := into[openapi.MemberList](t, a.call(t, g.ada, http.MethodGet, spacePath(g.space, "/members?role=guest"), nil), http.StatusOK).Items
	if !sameIDs(memberIDs(guests), []uuid.UUID{g.gilMember}) {
		t.Errorf("the guests of the space are %v", names(guests))
	}
	if got := a.conversation(t, g.kim, g.space, g.shared.Id).GuestCount; got != 1 {
		t.Errorf("the shared channel shows %d guests, want 1", got)
	}
	space := into[openapi.Space](t, a.call(t, g.ada, http.MethodGet, spacePath(g.space), nil), http.StatusOK)
	if space.Usage == nil || space.Usage.Members != 3 || space.Usage.Guests != 1 {
		t.Errorf("the numbers of the space are %+v, want 3 members and 1 guest", space.Usage)
	}
	if own := into[openapi.Space](t, a.call(t, gil, http.MethodGet, spacePath(g.space), nil), http.StatusOK); own.Usage != nil || own.Membership.Role != openapi.RoleGuest {
		t.Errorf("the guest sees the space with the numbers %+v as %s", own.Usage, own.Membership.Role)
	}

	// The conversations of the guest are theirs; the rest of the space does not exist for them.
	if got := conversationIDs(a.conversations(t, gil, g.space)); !sameIDs(got, []uuid.UUID{g.shared.Id}) {
		t.Errorf("the guest is in %v, want only the shared channel", got)
	}
	// The mentions of a message name only whom the guest sees; the token of the others stays text.
	message := into[openapi.Message](t, a.call(t, gil, http.MethodGet, messagePath(g.space, g.shared.Id, g.said.Id), nil), http.StatusOK)
	var mentioned []uuid.UUID
	for _, ref := range message.Mentions {
		mentioned = append(mentioned, ref.Id)
		if ref.Guest != (ref.Id == g.gilMember) {
			t.Errorf("the mention of %s says guest %t", ref.Name, ref.Guest)
		}
	}
	if !sameIDs(mentioned, []uuid.UUID{g.gilMember, g.kimMember}) {
		t.Errorf("the guest reads the mentions %v", message.Mentions)
	}
	if all := into[openapi.Message](t, a.call(t, g.kim, http.MethodGet, messagePath(g.space, g.shared.Id, g.said.Id), nil), http.StatusOK); len(all.Mentions) != 3 {
		t.Errorf("a member reads %d mentions, want all 3", len(all.Mentions))
	}
	notification := into[openapi.Notification](t, a.call(t, gil, http.MethodGet, spacePath(g.space, "/notifications/", g.said.Id.String()), nil), http.StatusOK)
	if leaked := g.leaks([]byte(notification.Title + notification.Body)); len(leaked) > 0 || !strings.Contains(notification.Body, "@Kim") {
		t.Errorf("the notification of the guest reads %q / %q", notification.Title, notification.Body)
	}
	// The search runs through what the guest belongs to.
	if got := a.found(t, gil, g.space, "plan"); len(got) != 0 {
		t.Errorf("the guest finds %v in a channel they are not in", got)
	}
	if got := a.found(t, gil, g.space, "agenda"); !slices.Equal(got, []string{"the agenda"}) {
		t.Errorf("the guest finds %v in their own channel", got)
	}
	// A guest mentions only whom they see: the token for anybody else stays text and tells nobody.
	written := a.say(t, gil, g.space, g.shared.Id, "is <@"+g.member.String()+"> here, <@"+g.kimMember.String()+">?")
	if len(written.Mentions) != 1 || written.Mentions[0].Id != g.kimMember {
		t.Errorf("the guest mentioned %v", written.Mentions)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1 and member_id = $2", written.Id, g.member); n != 0 {
		t.Error("the mention of somebody the guest does not see was stored")
	}
	// The guest edits and deletes what they wrote, and nothing of anybody else's (the matrix compares a guest with
	// a member at somebody else's message, where both are refused).
	if got := a.call(t, gil, http.MethodPatch, messagePath(g.space, g.shared.Id, written.Id), object{"body": "is anybody here?"}); got.status != http.StatusOK {
		t.Errorf("the guest edits their own message: status %d, body %q", got.status, got.body)
	}
	// An edit names only whom they see as well: nobody is even looked for because of anybody else's token.
	a.edit(t, gil, g.space, g.shared.Id, written.Id, "is <@"+g.member.String()+"> here?")
	if n := a.count(t, "select count(*) from river.river_job where kind = $1", chat.NotifyNamedArgs{}.Kind()); n != 0 {
		t.Errorf("the edit queued %d jobs for a mention of somebody the guest does not see", n)
	}
	if got := a.call(t, gil, http.MethodPatch, messagePath(g.space, g.shared.Id, g.said.Id), object{"body": "mine now"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the guest edits a message of ada: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, gil, http.MethodDelete, messagePath(g.space, g.shared.Id, g.said.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the guest deletes a message of ada: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, gil, http.MethodDelete, messagePath(g.space, g.shared.Id, written.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("the guest deletes their own message: status %d, body %q", got.status, got.body)
	}
	// A direct conversation only with whom the guest sees.
	if got := a.call(t, gil, http.MethodPost, spacePath(g.space, "/direct-conversations"), object{"memberIds": []uuid.UUID{g.member}}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("the guest opens a direct conversation with somebody they do not see: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, gil, http.MethodPost, spacePath(g.space, "/direct-conversations"), object{"memberIds": []uuid.UUID{g.kimMember}}), http.StatusCreated)
	if got := conversationIDs(a.conversations(t, gil, g.space)); !sameIDs(got, []uuid.UUID{g.shared.Id, direct.Id}) {
		t.Errorf("the guest is in %v after opening a direct conversation", got)
	}
	// Whoever the guest shares a conversation with stays visible as long as they do: a member who leaves
	// the shared channel disappears for the guest.
	if got := a.call(t, g.kim, http.MethodDelete, conversationMemberPath(g.space, g.shared.Id, g.kimMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("kim leaves: status %d", got.status)
	}
	if got := a.call(t, gil, http.MethodGet, memberPath(g.space, g.kimMember), nil); got.status != http.StatusOK {
		t.Errorf("the guest no longer sees the member of their direct conversation: status %d", got.status)
	}
	if got := a.call(t, gil, http.MethodGet, memberPath(g.space, g.member), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the guest sees a member they share nothing with: status %d, body %q", got.status, got.body)
	}
}

// What the space has built for itself is not a guest's: its groups, its own commands and its workflows do not
// exist for them, in their own channel either. What a member reads of them there stays text for the guest, and
// a list of channels is no directory: it holds the channels the guest belongs to.
func TestAGuestUsesNothingTheSpaceBuiltForItself(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	gil, ada, kim := g.gil, g.ada, g.kim

	// Groups. A guest belongs to none: for the groups of the space, the guest is not there.
	if got := a.call(t, ada, http.MethodPut, groupPath(g.space, g.group.Id, "/members/", g.gilMember.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a guest is put into a group: status %d, body %q", got.status, got.body)
	}
	a.addToGroup(t, ada, g.space, g.group.Id, g.kimMember)
	// A member names the group in the guest's channel: the member reads the group, the guest the token.
	said := a.say(t, ada, g.space, g.shared.Id, "over to "+groupMention(g.group.Id))
	if len(said.GroupMentions) != 1 {
		t.Fatalf("the message mentions the groups %+v, want the crew", said.GroupMentions)
	}
	read := into[openapi.Message](t, a.call(t, gil, http.MethodGet, messagePath(g.space, g.shared.Id, said.Id), nil), http.StatusOK)
	if len(read.GroupMentions) != 0 || !strings.Contains(read.Body, groupMention(g.group.Id)) {
		t.Errorf("the guest reads the group mentions %+v in %q", read.GroupMentions, read.Body)
	}
	pinned := a.call(t, gil, http.MethodPut, conversationPath(g.space, g.shared.Id, "/pins/", said.Id.String()), nil)
	if pinned.status != http.StatusOK || len(g.leaks(pinned.body)) > 0 || len(into[openapi.Message](t, pinned, http.StatusOK).GroupMentions) != 0 {
		t.Errorf("the guest pins the message: status %d, body %q", pinned.status, pinned.body)
	}
	// A guest names no group: the token stays text and reaches nobody.
	written := a.say(t, gil, g.space, g.shared.Id, "hello "+groupMention(g.group.Id))
	if len(written.GroupMentions) != 0 {
		t.Errorf("the guest mentioned the groups %+v", written.GroupMentions)
	}
	if n := a.count(t, "select count(*) from mentions where message_id = $1", written.Id); n != 0 {
		t.Errorf("the group a guest named reached %d members", n)
	}
	// So does what a guest schedules: the names of whom they do not see stay tokens, now and when it is sent.
	later := a.schedule(t, gil, g.space, g.shared.Id, object{"body": "tomorrow <@" + g.member.String() + "> and <@" + g.kimMember.String() + ">"})
	if len(later.Mentions) != 1 || later.Mentions[0].Id != g.kimMember {
		t.Errorf("the scheduled message of the guest mentions %+v, want kim only", later.Mentions)
	}
	a.startWorker(t)
	a.due(t)
	eventually(t, "the guest's scheduled message sent", func() bool {
		return a.count(t, "select count(*) from messages where client_id = $1", later.ClientId) == 1
	})
	mentionOf := func(member uuid.UUID) int {
		return a.count(t, `select count(*) from mentions mn join messages m on m.space_id = mn.space_id and m.id = mn.message_id
		                   where m.client_id = $1 and mn.member_id = $2`, later.ClientId, member)
	}
	if kim, mia := mentionOf(g.kimMember), mentionOf(g.member); kim != 1 || mia != 0 {
		t.Errorf("the guest's scheduled message, sent, mentions kim %d and mia %d times, want once and never", kim, mia)
	}

	// The commands of the space: a member is offered them, a guest only the built-in ones.
	custom := func(who *person) []string {
		var names []string
		for _, command := range into[openapi.CommandList](t, a.call(t, who, http.MethodGet, spacePath(g.space, "/commands"), nil), http.StatusOK).Items {
			if command.Source == openapi.Custom {
				names = append(names, command.Name)
			}
		}
		return names
	}
	if got := custom(kim); !slices.Equal(got, []string{"deploy"}) {
		t.Fatalf("a member is offered the commands %v of the space, want deploy", got)
	}
	if got := custom(gil); len(got) != 0 {
		t.Errorf("the guest is offered the commands %v of the space", got)
	}
	if got := a.run(t, gil, g.space, g.shared.Id, "/deploy now"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("the guest runs a command of the space: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, gil, g.space, g.shared.Id, "/me waves"); got.status != http.StatusOK {
		t.Errorf("the guest runs a built-in command: status %d, body %q", got.status, got.body)
	}

	// Workflows: one that is switched on in the guest's channel is neither listed for them nor started by them.
	handover := a.running(t, ada, g.space, g.shared.Id, "Handover", object{"botId": g.bot.Id})
	if got := a.call(t, kim, http.MethodGet, conversationPath(g.space, g.shared.Id, "/workflows"), nil); got.status != http.StatusOK || !strings.Contains(string(got.body), "Handover") {
		t.Fatalf("a member lists the workflows of the channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, gil, http.MethodGet, conversationPath(g.space, g.shared.Id, "/workflows"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the guest lists the workflows of the channel: status %d, body %q", got.status, got.body)
	}
	if got := a.startRun(t, gil, g.space, g.shared.Id, handover.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("the guest starts a workflow: status %d, body %q", got.status, got.body)
	}

	// The list of channels holds the guest's own and no other, by name or by ID.
	channels := func(query string) []uuid.UUID {
		return conversationIDs(into[openapi.ConversationList](t, a.call(t, gil, http.MethodGet, spacePath(g.space, "/channels"+query), nil), http.StatusOK).Items)
	}
	if got := channels(""); !sameIDs(got, []uuid.UUID{g.shared.Id}) {
		t.Errorf("the guest lists the channels %v, want only the shared one", got)
	}
	if got := channels("?id=" + g.backroom.Id.String() + "&id=" + g.shared.Id.String()); !sameIDs(got, []uuid.UUID{g.shared.Id}) {
		t.Errorf("the guest resolves the channels %v, want only the shared one", got)
	}

	// A member who becomes a guest leaves the groups of the space.
	if got := a.call(t, ada, http.MethodPatch, memberPath(g.space, g.kimMember), object{"role": "guest"}); got.status != http.StatusOK {
		t.Fatalf("make kim a guest: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from user_group_members where member_id = $1", g.kimMember); n != 0 {
		t.Errorf("a member who became a guest is still in %d groups", n)
	}
	if got := a.call(t, kim, http.MethodGet, spacePath(g.space, "/groups"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member who became a guest lists the groups: status %d, body %q", got.status, got.body)
	}
}

// An invitation shows the channels it puts its guest into only to who sees them: of a private channel of
// others, whoever manages invitations learns that there is one more, and nothing else.
func TestAnInvitationShowsItsChannelsOnlyToWhoSeesThem(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	if got := a.call(t, g.ada, http.MethodPatch, memberPath(g.space, g.kimMember), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("make kim an admin: status %d, body %q", got.status, got.body)
	}
	invited := a.inviteGuest(t, g.ada, g.space, "client@example.com", []uuid.UUID{g.shared.Id, g.vault.Id}, nil)
	created := into[openapi.Invitation](t, invited, http.StatusCreated)
	if !sameIDs(created.ChannelIds, []uuid.UUID{g.shared.Id, g.vault.Id}) || created.ChannelCount != 2 {
		t.Errorf("ada, who is in both channels, gets back %v of %d", created.ChannelIds, created.ChannelCount)
	}
	find := func(who *person) openapi.Invitation {
		t.Helper()
		for _, invitation := range a.invitations(t, who, g.space) {
			if invitation.Id == created.Id {
				return invitation
			}
		}
		t.Fatalf("%s does not find the invitation", who.name)
		return openapi.Invitation{}
	}
	if got := find(g.ada); !sameIDs(got.ChannelIds, []uuid.UUID{g.shared.Id, g.vault.Id}) || got.ChannelCount != 2 {
		t.Errorf("ada lists the channels %v of %d", got.ChannelIds, got.ChannelCount)
	}
	// Kim manages invitations and is not in the vault.
	if got := find(g.kim); !sameIDs(got.ChannelIds, []uuid.UUID{g.shared.Id}) || got.ChannelCount != 2 {
		t.Errorf("an admin outside the private channel lists the channels %v of %d", got.ChannelIds, got.ChannelCount)
	}
	one := a.call(t, g.kim, http.MethodGet, spacePath(g.space, "/invitations/", created.Id.String()), nil)
	if got := into[openapi.Invitation](t, one, http.StatusOK); !sameIDs(got.ChannelIds, []uuid.UUID{g.shared.Id}) || got.ChannelCount != 2 || strings.Contains(string(one.body), g.vault.Id.String()) {
		t.Errorf("an admin outside the private channel reads the invitation %q", one.body)
	}
	// The audit log keeps that it is one as a guest and into how many channels, not which.
	if n := a.count(t, `select count(*) from audit_events where action = 'invitation.created' and target_id = $1
	                     and data = '{"kind": "email", "role": "guest", "channels": 2}'::jsonb`, created.Id); n != 1 {
		t.Errorf("the audit log has %d entries for the invitation as a guest into two channels, want 1", n)
	}
}

// Whoever goes takes their picture in the space along. The guests who shared a conversation with them hear it,
// although a list read after the removal no longer finds them.
func TestAGuestHearsThatAMemberWhoWentTookTheirPicture(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	into[openapi.Member](t, a.setPicture(t, g.kim, memberPath(g.space, g.kimMember)+"/avatar", asPNG(t, plain(32, 32, color.NRGBA{G: 200, A: 255}))), http.StatusOK)
	l := a.startRealtime(t)
	gilTab := l.open(t, g.gil)
	if got := a.call(t, g.ada, http.MethodDelete, memberPath(g.space, g.kimMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove kim: status %d, body %q", got.status, got.body)
	}
	if got := gilTab.awaits(t, "member.updated"); got.MemberID != g.kimMember {
		t.Errorf("the guest heard of a new picture of %s, want kim", got.MemberID)
	}
}

// A command of the space answers through its address as the person who ran it. Whoever has become a guest since
// can no longer run it, nor post through the address it gave.
func TestACommandOfTheSpaceIsGoneForWhoBecameAGuest(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	team := a.channel(t, ada, acme, "team", nil)
	if got := a.putInto(t, ada, acme, team.Id, miaMember.Id); got.status != http.StatusCreated {
		t.Fatalf("add mia to the team: status %d, body %q", got.status, got.body)
	}
	system := a.commandReceiver(t, answers(""))
	a.customCommand(t, ada, acme, object{"name": "build", "url": system.url, "bot": object{"name": "Builder"}})
	a.ran(t, mia, acme, team.Id, "/build")
	address := system.last(t).call.ResponseUrl
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, miaMember.Id), object{"role": "guest"}); got.status != http.StatusOK {
		t.Fatalf("make mia a guest: status %d, body %q", got.status, got.body)
	}
	if got := a.followUp(t, address, object{"text": "Build started"}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the address of a member who became a guest posts: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, mia, acme, team.Id, "/build"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("a member who became a guest runs a command of the space: status %d, body %q", got.status, got.body)
	}

	// Somebody who becomes a guest while the system answers gets no answer posted in their name either.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, miaMember.Id), object{"role": "member"}); got.status != http.StatusOK {
		t.Fatalf("make mia a member again: status %d, body %q", got.status, got.body)
	}
	slow := a.commandReceiver(t, func(w http.ResponseWriter, _ openapi.CustomCommandCall) {
		if got := a.call(t, ada, http.MethodPatch, memberPath(acme, miaMember.Id), object{"role": "guest"}); got.status != http.StatusOK {
			t.Errorf("make mia a guest while the system answers: status %d, body %q", got.status, got.body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"responseType": "in_channel", "text": "deployed for <@&`+uuid.NewString()+`>"}`)
	})
	a.customCommand(t, ada, acme, object{"name": "deploy", "url": slow.url, "bot": object{"name": "Deployer"}})
	before := len(a.history(t, ada, acme, team.Id, ""))
	if got := a.run(t, mia, acme, team.Id, "/deploy"); !got.failed(t, http.StatusBadGateway, "command_failed") {
		t.Errorf("the answer for somebody who became a guest meanwhile: status %d, body %q", got.status, got.body)
	}
	if after := len(a.history(t, ada, acme, team.Id, "")); after != before {
		t.Errorf("the answer for somebody who became a guest was posted: %d messages, before %d", after, before)
	}
}

// The mark of a guest: nobody addresses a whole channel as a guest unless the space allows it to members
// and, on top, to guests.
func TestAGuestAddressesAWholeChannelOnlyWhenBothSwitchesAllowIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	everybody := func() answer {
		return a.post(t, g.gil, g.space, g.shared.Id, uuid.NewString(), "<@channel> look")
	}
	settings := func(body object) {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, g.ada, http.MethodGet, spacePath(g.space), nil), http.StatusOK)
		if got := a.call(t, g.ada, http.MethodPatch, spacePath(g.space), object{"settings": body}, ifMatch(current.Etag)); got.status != http.StatusOK {
			t.Fatalf("settings %v: status %d, body %q", body, got.status, got.body)
		}
	}
	if got := everybody(); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a guest addresses everybody by default: status %d, body %q", got.status, got.body)
	}
	settings(object{"guestsMayMentionChannel": true, "membersMayMentionChannel": false})
	if got := everybody(); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a guest addresses everybody while members may not: status %d, body %q", got.status, got.body)
	}
	settings(object{"membersMayMentionChannel": true})
	if got := everybody(); got.status != http.StatusCreated {
		t.Errorf("a guest may address everybody and cannot: status %d, body %q", got.status, got.body)
	}
}

// Invitations of guests: by e-mail only, from owners and admins, into channels the inviting person sees
// and never into the main channel.
func TestAGuestIsInvitedIntoChannelsAndNothingElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, max, gil := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "max"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "member")
	a.join(t, ada, acme, max, "admin")
	main := a.mainChannel(t, ada, acme)
	town := a.defaultChannel(t, ada, acme, "town")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	secret := a.channel(t, sam, acme, "secret", object{"private": true})
	archived := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, archived, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d", got.status)
	}
	// Members may invite, but not guests.
	current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayInvite": true}}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("settings: status %d", got.status)
	}
	if got := a.inviteGuest(t, sam, acme, gil.email, []uuid.UUID{lobby.Id}, nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member invites a guest: status %d, body %q", got.status, got.body)
	}
	tooMany := make([]uuid.UUID, spaces.MaxGuestChannels+1)
	for i := range tooMany {
		tooMany[i] = uuid.New()
	}
	for name, attempt := range map[string]struct {
		channels []uuid.UUID
		more     object
		fields   []string
	}{
		"no channel":                    {nil, nil, []string{"channelIds: required"}},
		"too many channels":             {tooMany, nil, []string{"channelIds: too_long"}},
		"a channel twice":               {[]uuid.UUID{lobby.Id, lobby.Id}, nil, []string{"channelIds: invalid"}},
		"the main channel":              {[]uuid.UUID{lobby.Id, main.Id}, nil, []string{"channelIds: not_allowed"}},
		"a channel that does not exist": {[]uuid.UUID{uuid.New()}, nil, []string{"channelIds: invalid"}},
		"a private channel of others":   {[]uuid.UUID{secret.Id}, nil, []string{"channelIds: invalid"}},
		"an archived channel":           {[]uuid.UUID{archived.Id}, nil, []string{"channelIds: invalid"}},
		"an end in the past":            {[]uuid.UUID{lobby.Id}, object{"guestUntil": time.Now().Add(-time.Hour)}, []string{"guestUntil: invalid"}},
	} {
		got := a.inviteGuest(t, max, acme, gil.email, attempt.channels, attempt.more)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}
	// A link reaches whoever has it; a guest is somebody in particular. And a member joins no channel of
	// the invitation's choosing.
	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"a guest by link":        {object{"kind": "link", "role": "guest", "channelIds": []uuid.UUID{lobby.Id}}, []string{"role: not_allowed"}},
		"channels for a member":  {object{"kind": "email", "email": gil.email, "channelIds": []uuid.UUID{lobby.Id}}, []string{"channelIds: not_allowed"}},
		"an end for a member":    {object{"kind": "email", "email": gil.email, "guestUntil": time.Now().Add(time.Hour)}, []string{"guestUntil: not_allowed"}},
		"a role nobody is given": {object{"kind": "email", "email": gil.email, "role": "owner"}, []string{"role: invalid"}},
	} {
		got := a.call(t, max, http.MethodPost, spacePath(acme, "/invitations"), attempt.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}

	// Invited again, the address gets what the last invitation says.
	until := time.Now().Add(30 * 24 * time.Hour).UTC().Truncate(time.Second)
	first := into[openapi.Invitation](t, a.inviteGuest(t, max, acme, gil.email, []uuid.UUID{town.Id}, nil), http.StatusCreated)
	again := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, gil.email, []uuid.UUID{lobby.Id}, object{"guestUntil": until}), http.StatusCreated)
	if again.Id != first.Id || again.Role != openapi.InvitedRoleGuest || !sameIDs(again.ChannelIds, []uuid.UUID{lobby.Id}) || again.GuestUntil == nil || !again.GuestUntil.Equal(until) {
		t.Errorf("the renewed invitation = %+v", again)
	}
	listed := a.invitations(t, ada, acme)
	if len(listed) != 1 || !sameIDs(listed[0].ChannelIds, []uuid.UUID{lobby.Id}) {
		t.Errorf("the invitations of the space = %+v", listed)
	}
	// A member who may invite does not send an invitation as a guest again either.
	if got := a.call(t, sam, http.MethodPost, spacePath(acme, "/invitations/"+again.Id.String()+"/deliveries"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member sends a guest invitation again: status %d, body %q", got.status, got.body)
	}
	offered := into[openapi.AccountInvitationList](t, a.call(t, gil, http.MethodGet, "/api/v1/account/invitations", nil), http.StatusOK).Items
	if len(offered) != 1 || offered[0].Role != openapi.InvitedRoleGuest {
		t.Errorf("the guest is offered %+v", offered)
	}

	accepted := into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, gil, again.Id), http.StatusCreated)
	if accepted.Member.Role != openapi.RoleGuest || accepted.Space.Membership.Role != openapi.RoleGuest || accepted.Member.GuestUntil == nil || !accepted.Member.GuestUntil.Equal(until) {
		t.Errorf("the guest joined as %+v", accepted.Member)
	}
	// Into the channel of the invitation, and not into the main or a default channel.
	if got := conversationIDs(a.conversations(t, gil, acme)); !sameIDs(got, []uuid.UUID{lobby.Id}) {
		t.Errorf("the guest is in %v, want only the lobby", got)
	}
	if got := a.conversation(t, ada, acme, main.Id).MemberCount; got != 3 {
		t.Errorf("the main channel has %d members after the guest joined, want 3", got)
	}
	// Seen by owners and admins with the end date; a member sees the guest, but not the date.
	if got := a.member(t, ada, acme, accepted.Member.Id); got.GuestUntil == nil {
		t.Error("the owner does not see the end date of the guest")
	}
	if got := a.member(t, sam, acme, accepted.Member.Id); got.Role != openapi.RoleGuest || got.GuestUntil != nil {
		t.Errorf("a member sees the guest as %s with the end %v", got.Role, got.GuestUntil)
	}
}

// Who becomes a guest leaves the main channel and keeps every other conversation; a guest who becomes a
// member joins the main and default channels. Nobody is owner or admin while a guest, and the main channel
// has no guests.
func TestAGuestBecomesAMemberAndBack(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, max := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "max")
	acme := a.space(t, ada, "acme")
	samMember := a.join(t, ada, acme, sam, "member").Id
	a.join(t, ada, acme, max, "admin")
	main := a.mainChannel(t, ada, acme)
	town := a.defaultChannel(t, ada, acme, "town")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	if got := a.putInto(t, ada, acme, lobby.Id, samMember); got.status != http.StatusCreated {
		t.Fatalf("add to the lobby: status %d", got.status)
	}

	role := func(who *person, role string) answer {
		return a.call(t, who, http.MethodPatch, memberPath(acme, samMember), object{"role": role})
	}
	// Sam follows a thread in the main channel: it goes with the channel when he becomes a guest, so that he
	// starts afresh there as a member again, like anybody who comes back to a channel.
	root := a.say(t, ada, acme, main.Id, "who is in?")
	a.reply(t, sam, acme, main.Id, root.Id, "me")
	followed := func() int {
		return a.count(t, "select count(*) from thread_subscriptions where member_id = $1 and root_id = $2", samMember, root.Id)
	}
	if followed() != 1 {
		t.Fatal("whoever replies does not follow the thread")
	}
	for _, next := range []string{"admin", "owner"} {
		if got := role(ada, "guest"); got.status != http.StatusOK {
			t.Fatalf("make a guest: status %d, body %q", got.status, got.body)
		}
		if got := role(ada, next); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("a guest becomes %s: status %d, body %q", next, got.status, got.body)
		}
		if followed() != 0 {
			t.Error("a member who became a guest still follows a thread of the main channel")
		}
		if got := role(ada, "member"); got.status != http.StatusOK {
			t.Fatalf("make a member again: status %d, body %q", got.status, got.body)
		}
	}
	if got := role(sam, "guest"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member makes themselves a guest: status %d, body %q", got.status, got.body)
	}

	if got := role(max, "guest"); got.status != http.StatusOK {
		t.Fatalf("an admin makes a guest: status %d, body %q", got.status, got.body)
	}
	if got := conversationIDs(a.conversations(t, sam, acme)); !sameIDs(got, []uuid.UUID{town.Id, lobby.Id}) {
		t.Errorf("the new guest is in %v, want town and lobby without the main channel", got)
	}
	// The main channel takes no guest, and a channel with a guest does not become the main channel.
	if got := a.putInto(t, ada, acme, main.Id, samMember); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("a guest is added to the main channel: status %d, body %q", got.status, got.body)
	}
	fresh := a.conversation(t, ada, acme, lobby.Id)
	if got := a.patchChannel(t, ada, acme, fresh, object{"main": true}); !got.failed(t, http.StatusConflict, "channel_has_guests") {
		t.Errorf("a channel with a guest becomes the main channel: status %d, body %q", got.status, got.body)
	}
	// Nobody joins on their own as a guest: a public channel they are not in does not exist for them. A
	// member adds nobody as a guest, an admin does.
	other := a.channel(t, ada, acme, "other", nil)
	if got := a.putInto(t, sam, acme, other.Id, samMember); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a guest joins a channel on their own: status %d, body %q", got.status, got.body)
	}
	if got := a.putInto(t, sam, acme, town.Id, samMember); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a guest adds themselves to a channel they are in: status %d, body %q", got.status, got.body)
	}
	mo := a.person(t, "mo")
	moMember := a.join(t, ada, acme, mo, "member").Id
	if got := a.putInto(t, mo, acme, other.Id, moMember); got.status != http.StatusCreated {
		t.Fatalf("a member joins: status %d, body %q", got.status, got.body)
	}
	if got := a.putInto(t, mo, acme, other.Id, samMember); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member adds a guest: status %d, body %q", got.status, got.body)
	}
	if got := a.putInto(t, max, acme, other.Id, samMember); got.status != http.StatusCreated {
		t.Errorf("an admin adds a guest to a public channel: status %d, body %q", got.status, got.body)
	}

	// A default channel made while Sam is a guest is not his yet; becoming a member puts him into it.
	square := a.defaultChannel(t, ada, acme, "square")
	if got := conversationIDs(a.conversations(t, sam, acme)); slices.Contains(got, square.Id) {
		t.Errorf("the guest is in the new default channel: %v", got)
	}
	if got := role(ada, "member"); got.status != http.StatusOK {
		t.Fatalf("make a member: status %d, body %q", got.status, got.body)
	}
	if got := conversationIDs(a.conversations(t, sam, acme)); !sameIDs(got, []uuid.UUID{main.Id, town.Id, lobby.Id, other.Id, square.Id}) {
		t.Errorf("the guest made a member is in %v, want the main channel and the default channels", got)
	}
}

// A guest reads who wrote in their conversation, also somebody who has left it since, but gets no picture of
// a member they no longer see: its route would answer them 404.
func TestAGuestGetsNoPictureOfSomebodyTheyDoNotSee(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	author := func(who *person) openapi.MemberRef {
		t.Helper()
		for _, message := range a.history(t, who, g.space, g.shared.Id, "") {
			if message.Id == g.said.Id {
				return message.Author
			}
		}
		t.Fatalf("%s does not find the message of ada", who.name)
		return openapi.MemberRef{}
	}
	reactor := func(who *person) openapi.MemberRef {
		t.Helper()
		listed := into[openapi.ReactionList](t, a.call(t, who, http.MethodGet, messagePath(g.space, g.shared.Id, g.said.Id)+"/reactions", nil), http.StatusOK)
		for _, reaction := range listed.Items {
			if reaction.Member.Id == g.adaMember {
				return reaction.Member
			}
		}
		t.Fatalf("%s does not find the reaction of ada", who.name)
		return openapi.MemberRef{}
	}
	if got := a.call(t, g.ada, http.MethodPut, reactionPath(g.space, g.shared.Id, g.said.Id, "👍"), nil); got.status != http.StatusOK {
		t.Fatalf("ada reacts: status %d, body %q", got.status, got.body)
	}
	if author(g.gil).AvatarUrl == nil || reactor(g.gil).AvatarUrl == nil {
		t.Fatal("the guest does not get the picture of ada, who shares the channel with them")
	}
	if got := a.call(t, g.ada, http.MethodDelete, spacePath(g.space, "/conversations/"+g.shared.Id.String()+"/members/"+g.adaMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("ada leaves the shared channel: status %d, body %q", got.status, got.body)
	}
	if got := author(g.gil); got.Name != "Ada" || got.AvatarUrl != nil {
		t.Errorf("the guest gets the author %+v of ada, who left the channel", got)
	}
	if got := reactor(g.gil); got.Name != "Ada" || got.AvatarUrl != nil {
		t.Errorf("the guest gets the reactor %+v of ada, who left the channel", got)
	}
	if author(g.kim).AvatarUrl == nil || reactor(g.kim).AvatarUrl == nil {
		t.Error("a member no longer gets the picture of ada")
	}

	// What the guest does to the message tells everybody in the channel, and their browsers put the event in
	// place of what they hold: it carries what they read, not what the guest gets back.
	l := a.startRealtime(t)
	kimTab := l.open(t, g.kim)
	own := a.call(t, g.gil, http.MethodPut, reactionPath(g.space, g.shared.Id, g.said.Id, "🎉"), nil)
	if got := into[openapi.Message](t, own, http.StatusOK); got.Author.AvatarUrl != nil || len(got.Mentions) != 2 {
		t.Errorf("the guest gets back the author %+v and %d mentions", got.Author, len(got.Mentions))
	}
	heard := kimTab.hears(t, "message.updated")[0].Message
	if heard == nil || heard.Author.AvatarUrl == nil {
		t.Fatalf("the event of the guest's reaction carries the author %+v", heard)
	}
	// Of the mentioned, the event names who belongs to the channel: the guest and kim, not ada and mia.
	var named []uuid.UUID
	for _, ref := range heard.Mentions {
		named = append(named, ref.Id)
	}
	if !sameIDs(named, []uuid.UUID{g.gilMember, g.kimMember}) {
		t.Errorf("the event of the guest's reaction mentions %v", heard.Mentions)
	}
}

// expireGuests runs the job that deactivates guests at their end date, the way worker does.
func (a *app) expireGuests(t *testing.T) {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	channels := chat.NewService(tenants, jobs, a.public, a.store)
	channels.UseMedia(a.media, apptest.CallPeople)
	err = spaces.NewGuestExpiryWorker(tenants, channels).Work(context.Background(), &river.Job[spaces.GuestExpiryArgs]{JobRow: &rivertype.JobRow{ID: 1}})
	if err != nil {
		t.Fatal(err)
	}
}

// A guest with an end date is deactivated once it has come; whoever lets them back in or makes them a
// member takes it away.
func TestAGuestIsDeactivatedAtTheirEndDate(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, gil, val := a.person(t, "ada"), a.person(t, "gil"), a.person(t, "val")
	acme := a.space(t, ada, "acme")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	until := time.Now().Add(time.Hour)
	invite := func(who *person) openapi.Member {
		invitation := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, who.email, []uuid.UUID{lobby.Id}, object{"guestUntil": until}), http.StatusCreated)
		return into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, who, invitation.Id), http.StatusCreated).Member
	}
	gilMember, valMember := invite(gil), invite(val)

	a.expireGuests(t)
	if got := a.member(t, ada, acme, gilMember.Id); got.Status != openapi.MemberStatusActive {
		t.Fatalf("a guest is deactivated before their end date: %s", got.Status)
	}
	a.sql(t, "update memberships set guest_until = now() - interval '1 minute' where id = any($1)", []uuid.UUID{gilMember.Id, valMember.Id})
	// val became a member in the meantime: the date is gone, and so is the end.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, valMember.Id), object{"role": "member"}); got.status != http.StatusOK {
		t.Fatalf("make a member: status %d", got.status)
	}
	a.expireGuests(t)
	if got := a.member(t, ada, acme, gilMember.Id); got.Status != openapi.MemberStatusDeactivated {
		t.Errorf("the guest is %s after their end date", got.Status)
	}
	if got := a.member(t, ada, acme, valMember.Id); got.Status != openapi.MemberStatusActive || got.GuestUntil != nil {
		t.Errorf("the guest who became a member is %s with the end %v", got.Status, got.GuestUntil)
	}
	if n := a.count(t, "select count(*) from audit_events where target_id = $1 and action = 'member.deactivated' and actor_id is null and data->>'reason' = 'expired'", gilMember.Id); n != 1 {
		t.Errorf("%d audit entries for the end of the guest, want 1", n)
	}
	if got := a.call(t, gil, http.MethodGet, spacePath(acme), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the guest still gets into the space: status %d", got.status)
	}
	// Let back in, the guest stays for good.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, gilMember.Id), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d", got.status)
	}
	if got := a.member(t, ada, acme, gilMember.Id); got.Status != openapi.MemberStatusActive || got.GuestUntil != nil {
		t.Errorf("the guest let back in is %s with the end %v", got.Status, got.GuestUntil)
	}
	if got := a.call(t, gil, http.MethodGet, spacePath(acme), nil); got.status != http.StatusOK {
		t.Errorf("the guest let back in does not get into the space: status %d, body %q", got.status, got.body)
	}
}

// An invitation as a guest whose end date comes before anybody accepts it has run out: nobody would join
// past their end, and it is in no list and is not sent, not even by the e-mail still waiting.
func TestAGuestInvitationRunsOutAtTheEndDate(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, lia := a.person(t, "ada"), a.person(t, "lia")
	acme := a.space(t, ada, "acme")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	invitation := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, lia.email, []uuid.UUID{lobby.Id}, object{"guestUntil": time.Now().Add(time.Hour)}), http.StatusCreated)
	offered := func() []openapi.AccountInvitation {
		return into[openapi.AccountInvitationList](t, a.call(t, lia, http.MethodGet, "/api/v1/account/invitations", nil), http.StatusOK).Items
	}
	if len(a.invitations(t, ada, acme)) != 1 || len(offered()) != 1 {
		t.Fatal("the invitation is not listed before its end date")
	}

	a.sql(t, "update invitations set guest_until = now() - interval '1 minute' where id = $1", invitation.Id)
	if got := a.acceptAsAccount(t, lia, invitation.Id); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("accepted after the end date: status %d, body %q", got.status, got.body)
	}
	if got := a.invitations(t, ada, acme); len(got) != 0 {
		t.Errorf("the space still lists %+v", got)
	}
	if got := offered(); len(got) != 0 {
		t.Errorf("the guest is still offered %+v", got)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/"+invitation.Id.String()+"/deliveries"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("sent again after the end date: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/"+invitation.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("revoked after the end date: status %d, body %q", got.status, got.body)
	}
	// The e-mail that had not gone out yet stays unsent.
	a.startWorker(t)
	eventually(t, "the end of the job", func() bool {
		return slices.Equal(a.jobs(t, "invitation_email"), []string{"completed"})
	})
	if got := a.outbox.To(lia.email); len(got) != 0 {
		t.Errorf("%d e-mails sent after the end date", len(got))
	}
	// Invited again with a new date, the address can join.
	again := into[openapi.Invitation](t, a.inviteGuest(t, ada, acme, lia.email, []uuid.UUID{lobby.Id}, nil), http.StatusCreated)
	if got := a.acceptAsAccount(t, lia, again.Id); got.status != http.StatusCreated {
		t.Errorf("accepting the renewed invitation: status %d, body %q", got.status, got.body)
	}
}

// The connection of a guest listens to their own conversations and to what concerns them; the events of
// the space as a whole do not reach it.
func TestAGuestHearsOnlyOfWhatTheyBelongTo(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	l := a.startRealtime(t)
	gilTab, kimTab := l.open(t, g.gil), l.open(t, g.kim)

	// In a channel the guest is not in, and about it.
	a.say(t, g.ada, g.space, g.backroom.Id, "more plans")
	if got := a.patchChannel(t, g.ada, g.space, g.backroom, object{"name": "den"}); got.status != http.StatusOK {
		t.Fatalf("rename: status %d", got.status)
	}
	kimTab.hears(t, "conversation.changed")
	a.channel(t, g.ada, g.space, "town", nil)
	kimTab.hears(t, "conversation.changed")
	// About a member the guest does not see.
	if got := a.call(t, g.ada, http.MethodPatch, memberPath(g.space, g.member), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("make mia an admin: status %d", got.status)
	}
	kimTab.hears(t, "members.changed")
	l.quiet(t, gilTab, kimTab)

	// About a member the guest shares a channel with.
	if got := a.call(t, g.kim, http.MethodPatch, memberPath(g.space, g.kimMember), object{"displayName": "Kimberly"}); got.status != http.StatusOK {
		t.Fatalf("rename kim: status %d", got.status)
	}
	// The space hears both for one more release (docs/specification.md 5.8); the guest hears, on their own
	// devices, what the space hears, because they share a channel with her.
	kimTab.hears(t, "members.changed", "member.updated")
	if got := gilTab.hears(t, "members.changed", "member.updated")[1]; got.MemberID != g.kimMember {
		t.Errorf("the guest heard of a new name of %s, want kim", got.MemberID)
	}
	// What is said in the shared channel, with the mentions of those who are in it only.
	a.say(t, g.ada, g.space, g.shared.Id, "ask <@"+g.member.String()+"> or <@"+g.kimMember.String()+">")
	for _, b := range []*tab{gilTab, kimTab} {
		got := b.hears(t, "message.created")[0]
		if got.Message == nil || len(got.Message.Mentions) != 1 || got.Message.Mentions[0].Id != g.kimMember {
			t.Errorf("%s heard the message %+v", b.who.name, got.Message)
		}
	}
	// A change to the shared channel, which is public.
	if got := a.patchChannel(t, g.ada, g.space, a.conversation(t, g.ada, g.space, g.shared.Id), object{"topic": "Agenda"}); got.status != http.StatusOK {
		t.Fatalf("set topic: status %d", got.status)
	}
	for _, b := range []*tab{gilTab, kimTab} {
		if got := b.hears(t, "conversation.changed")[0]; got.ConversationID != g.shared.Id {
			t.Errorf("%s heard of a change to %s", b.who.name, got.ConversationID)
		}
	}
	// The space itself.
	current := into[openapi.Space](t, a.call(t, g.ada, http.MethodGet, spacePath(g.space), nil), http.StatusOK)
	if got := a.call(t, g.ada, http.MethodPatch, spacePath(g.space), object{"name": "Acme Inc"}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Fatalf("rename the space: status %d", got.status)
	}
	gilTab.hears(t, "space.changed")
	kimTab.hears(t, "space.changed")
	l.quiet(t, gilTab, kimTab)

	// The status of members: only of those the guest sees.
	statuses := gilTab.watches(t, g.space, g.member, g.kimMember, g.adaMember)
	var told []uuid.UUID
	for id := range statuses {
		told = append(told, id)
	}
	if !sameIDs(told, []uuid.UUID{g.kimMember, g.adaMember}) {
		t.Errorf("the guest is told the status of %v, want kim and ada", statuses)
	}
}

// Whom a guest sees changes with the conversations they share: they hear members.changed on their own devices,
// next to the change of their conversations, and nobody hears of it who did not hear of the change before.
func TestAGuestHearsWhenWhomTheySeeChanges(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	g := a.guestWorld(t)
	l := a.startRealtime(t)
	gilTab, kimTab := l.open(t, g.gil), l.open(t, g.kim)

	// The only channel the guest shares with the others is deleted: whom they see changes as a whole.
	if got := a.call(t, g.ada, http.MethodDelete, spacePath(g.space, "/conversations/"+g.shared.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the shared channel: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "conversation.changed", "members.changed")
	kimTab.hears(t, "conversation.changed")
	l.quiet(t, gilTab, kimTab)

	// A member opens a direct conversation with the guest, who sees them from now on.
	if got := a.call(t, g.kim, http.MethodPost, spacePath(g.space, "/direct-conversations"), object{"memberIds": []uuid.UUID{g.gilMember}}); got.status != http.StatusCreated {
		t.Fatalf("open a direct conversation with the guest: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "members.changed", "conversations.changed")
	kimTab.hears(t, "conversations.changed")
	l.quiet(t, gilTab, kimTab)

	// The guest is put into a channel and taken out again.
	lobby := a.channel(t, g.ada, g.space, "lobby", nil)
	kimTab.hears(t, "conversation.changed")
	if got := a.putInto(t, g.ada, g.space, lobby.Id, g.gilMember); got.status != http.StatusCreated {
		t.Fatalf("add the guest to the lobby: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "members.changed", "conversations.changed")
	l.quiet(t, gilTab, kimTab)
	if got := a.call(t, g.ada, http.MethodDelete, conversationMemberPath(g.space, lobby.Id, g.gilMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("take the guest out of the lobby: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "conversations.changed", "members.changed")
	l.quiet(t, gilTab, kimTab)

	// Everybody is put into a channel of the guest's: whom they see changes as a whole.
	if got := a.putInto(t, g.ada, g.space, lobby.Id, g.gilMember); got.status != http.StatusCreated {
		t.Fatalf("add the guest to the lobby again: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "members.changed", "conversations.changed")
	l.quiet(t, gilTab, kimTab)
	// A group is put into the guest's channel, and a bot is let in: the guest sees them from now on, as when
	// somebody is added alone.
	if got := a.call(t, g.ada, http.MethodPost, conversationPath(g.space, lobby.Id, "/members"), object{"groupId": g.group.Id}); got.status != http.StatusOK {
		t.Fatalf("add the group to the lobby: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "conversation.changed", "members.changed")
	l.quiet(t, gilTab)
	a.webhook(t, g.ada, g.space, lobby.Id, object{"botId": g.bot.Id})
	gilTab.hears(t, "conversation.changed", "members.changed")
	l.quiet(t, gilTab)
	fresh := a.conversation(t, g.ada, g.space, lobby.Id)
	if got := a.patchChannel(t, g.ada, g.space, fresh, object{"default": true, "addExistingMembers": true}); got.status != http.StatusOK {
		t.Fatalf("make the lobby a default for everybody: status %d, body %q", got.status, got.body)
	}
	gilTab.hears(t, "conversation.changed", "members.changed")
	kimTab.hears(t, "conversation.changed", "conversations.changed")
	l.quiet(t, gilTab, kimTab)
}
