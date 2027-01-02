//go:build integration

package chat_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// Every person has a conversation with nobody but themselves in it, from the moment they enter a space
// (docs/specification.md 3.6): whoever creates the space, whoever joins, a guest as well. A bot has none.

// own returns the only direct conversation who belongs to, which has to be the one with themselves.
func own(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, member uuid.UUID) openapi.Conversation {
	t.Helper()
	list, err := d.Chat.ListConversations(t.Context(), who.Principal(), space.Id, nil, nil)
	if err != nil {
		t.Fatalf("conversations of %s: %v", who.Name, err)
	}
	var found []openapi.Conversation
	for _, conversation := range list.Items {
		if conversation.Kind == openapi.Dm {
			found = append(found, conversation)
		}
	}
	if len(found) != 1 || found[0].MemberCount != 1 || len(found[0].Participants) != 1 || found[0].Participants[0].Id != member {
		t.Fatalf("direct conversations of %s = %+v, want the one with themselves", who.Name, found)
	}
	return found[0]
}

// open opens the direct conversation with the given members and reports whether it was created.
func open(t *testing.T, d *apptest.Domain, who tenant.Principal, space openapi.Space, members ...uuid.UUID) (openapi.Conversation, bool, error) {
	t.Helper()
	return d.Chat.OpenDirectConversation(t.Context(), who, space.Id, openapi.DirectConversationOpen{MemberIds: members})
}

func TestEveryPersonHasAConversationOfTheirOwn(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, gil := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "gil")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	plans := d.Channel(t, ada, acme, "plans")
	address, role := "gil@example.com", openapi.InvitedRoleGuest
	invitation, err := d.Spaces.CreateInvitation(t.Context(), ada.Actor, acme.Id, openapi.InvitationCreate{
		Kind: openapi.Email, Email: &address, Role: &role, ChannelIds: &[]uuid.UUID{plans.Id},
	})
	if err != nil {
		t.Fatal(err)
	}
	accepted, _, err := d.Spaces.AcceptAccountInvitation(t.Context(), gil.Actor, invitation.Id)
	if err != nil {
		t.Fatal(err)
	}

	for _, person := range []struct {
		*apptest.Person
		member uuid.UUID
	}{{ada, acme.Membership.MemberId}, {bob, bobMember}, {gil, accepted.Member.Id}} {
		notes := own(t, d, person.Person, acme, person.member)
		// Asking for it finds it.
		if same, created, err := open(t, d, person.Principal(), acme, person.member); err != nil || created || same.Id != notes.Id {
			t.Errorf("%s opened %s (created: %t, error: %v), want %s", person.Name, same.Id, created, err, notes.Id)
		}
		// Should it be missing, as after joining through a pod of the release before, asking creates it.
		d.SQL(t, "delete from conversation_members where conversation_id = $1", notes.Id)
		d.SQL(t, "delete from conversations where id = $1", notes.Id)
		again, created, err := open(t, d, person.Principal(), acme, person.member)
		if err != nil || !created || own(t, d, person.Person, acme, person.member).Id != again.Id {
			t.Errorf("%s opened the missing one: %s (created: %t, error: %v)", person.Name, again.Id, created, err)
		}
	}

	bot, err := d.Spaces.CreateBot(t.Context(), ada.Actor, acme.Id, openapi.BotCreate{Name: "deploy"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := open(t, d, spaces.Actor{Bot: bot.Id}.Principal(), acme, bot.Id); !apptest.Refused(err, apierror.CodeInvalidRequest, "memberIds: invalid") {
		t.Errorf("a bot opens a conversation with itself: %v", err)
	}
	if n := d.Count(t, "select count(*) from conversation_members where member_id = $1", bot.Id); n != 0 {
		t.Errorf("a bot belongs to %d conversations, want none", n)
	}
}

// What somebody writes there is read and seen by nobody else, not even by an owner. The conversation itself stays, also
// for whoever leaves the space and comes back.
func TestTheOwnConversationStaysAndBelongsToOnePerson(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	adaMember, bobMember := acme.Membership.MemberId, d.Join(t, ada, acme, bob).Id
	notes := own(t, d, bob, acme, bobMember)

	d.Say(t, bob, acme, notes.Id, "buy cheese")
	if got := membership(t, d, bob, acme, notes.Id); got.LastReadSeq != 1 || got.UnreadCount != 0 {
		t.Errorf("after a note = %+v", got)
	}
	if _, err := d.Chat.GetConversation(t.Context(), ada.Principal(), acme.Id, notes.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("an owner reads the own conversation of a member: %v", err)
	}

	archived, etag := true, notes.Etag
	_, archive := d.Chat.UpdateConversation(t.Context(), bob.Principal(), acme.Id, notes.Id, &etag, openapi.ConversationUpdate{Archived: &archived})
	_, _, add := d.Chat.AddConversationMember(t.Context(), bob.Principal(), acme.Id, notes.Id, adaMember)
	for what, err := range map[string]error{
		"delete":       d.Chat.DeleteConversation(t.Context(), bob.Principal(), acme.Id, notes.Id),
		"leave":        d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, notes.Id, bobMember),
		"archive":      archive,
		"add somebody": add,
	} {
		if !apptest.Refused(err, apierror.CodeForbidden) {
			t.Errorf("%s: %v, want it to be forbidden", what, err)
		}
	}

	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, bobMember, false); err != nil {
		t.Fatal(err)
	}
	d.Join(t, ada, acme, bob)
	if again := own(t, d, bob, acme, bobMember); again.Id != notes.Id {
		t.Errorf("after coming back it is %s, want %s", again.Id, notes.Id)
	}
}

// Deleting the account deletes the conversation with oneself and everything in it, also in a space the person had left
// before (docs/specification.md 3.1): nobody else ever read it. What they wrote to others stays.
func TestTheOwnConversationGoesWithTheAccount(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme, zeta := d.Space(t, ada, "acme"), d.Space(t, ada, "zeta")
	bobMember, former := d.Join(t, ada, acme, bob).Id, d.Join(t, ada, zeta, bob).Id
	notes, left := own(t, d, bob, acme, bobMember), own(t, d, bob, zeta, former)
	kept := own(t, d, ada, acme, acme.Membership.MemberId)
	d.Say(t, ada, acme, kept.Id, "a note of Ada")
	cheese := d.Say(t, bob, acme, notes.Id, "buy cheese")
	d.Say(t, bob, zeta, left.Id, "buy bread")
	direct, _, err := open(t, d, bob.Principal(), acme, acme.Membership.MemberId)
	if err != nil {
		t.Fatal(err)
	}
	d.Say(t, bob, acme, direct.Id, "hello Ada")
	// What hangs on the conversation goes with it: a call that still runs there, what was to be sent later, and what Bob
	// wanted to be reminded of.
	if _, _, err := d.Chat.StartCall(t.Context(), bob.Principal(), acme.Id, notes.Id, openapi.NewCall{}); err != nil {
		t.Fatal(err)
	}
	_, _, err = d.Chat.CreateScheduledMessage(t.Context(), bob.Principal(), acme.Id, notes.Id, openapi.ScheduledMessageCreate{
		ClientId: uuid.New(), Body: "buy wine", SendAt: time.Now().Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	save(t, d, bob, acme, cheese.Id, time.Now().Add(time.Hour))
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, zeta.Id, former, false); err != nil {
		t.Fatal(err)
	}

	if err := d.Spaces.DeleteAccount(t.Context(), bob.AccountID, "bob@example.com"); err != nil {
		t.Fatal(err)
	}
	// An earlier run got as far as deleting the first of the two conversations: this one goes on behind it.
	err = d.Tenants.InSpaceAsSystem(t.Context(), acme.Id, func(scope *tenant.Scope) error {
		if err := scope.Lock(t.Context()); err != nil {
			return err
		}
		return d.Chat.ForgetOwnChat(t.Context(), chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: acme.Id, Actor: bobMember}, bobMember)
	})
	if err != nil {
		t.Fatal(err)
	}
	if entries := d.Count(t, "select count(*) from saved_messages where conversation_id = $1", notes.Id); entries != 0 || reminders(t, d) != 0 {
		t.Errorf("%d saved messages and %d reminders are left of the conversation, want none", entries, reminders(t, d))
	}
	deletion := spaces.NewAccountDeleteWorker(d.Tenants, d.Spaces, d.Deps.Store)
	if err := deletion.Work(t.Context(), &river.Job[spaces.AccountDeleteArgs]{Args: spaces.AccountDeleteArgs{AccountID: bob.AccountID}}); err != nil {
		t.Fatalf("delete the account: %v", err)
	}
	const purges = "select count(*) from river.river_job where kind = 'conversation_purge'"
	if n := d.Count(t, purges); n != 2 {
		t.Errorf("%d conversations wait for their removal, want the two of Bob", n)
	}
	for _, gone := range []chat.PurgeArgs{{SpaceID: acme.Id, ConversationID: notes.Id}, {SpaceID: zeta.Id, ConversationID: left.Id}} {
		if n := d.Count(t, "select count(*) from conversations where id = $1 and deleted_at is null", gone.ConversationID); n != 0 {
			t.Error("the conversation Bob had with nobody else is still in use")
		}
		if err := chat.NewPurgeWorker(d.Tenants, d.Jobs).Work(t.Context(), &river.Job[chat.PurgeArgs]{Args: gone}); err != nil {
			t.Fatalf("remove the conversation: %v", err)
		}
		for _, query := range []string{
			"select count(*) from conversations where id = $1",
			"select count(*) from messages where conversation_id = $1",
			"select count(*) from scheduled_messages where conversation_id = $1",
			"select count(*) from calls where conversation_id = $1",
		} {
			if n := d.Count(t, query, gone.ConversationID); n != 0 {
				t.Errorf("%s: %d, want 0", query, n)
			}
		}
	}
	for what, conversation := range map[string]uuid.UUID{"what Bob wrote to Ada": direct.Id, "the note of Ada": kept.Id} {
		if n := d.Count(t, "select count(*) from messages where conversation_id = $1", conversation); n != 1 {
			t.Errorf("%s: %d messages, want 1", what, n)
		}
	}
}
