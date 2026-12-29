//go:build integration

package chat_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
)

// What goes into a member's channel groups (docs/specification.md 3.24): every conversation they belong to, channels
// and direct messages in one order, and nothing else. How the routes answer has its tests in internal/api.

// sidebar is the member whose groups a test sorts.
type sidebar struct {
	*apptest.Domain
	who    *apptest.Person
	space  openapi.Space
	member uuid.UUID
	names  map[uuid.UUID]string
}

func (s *sidebar) group(t *testing.T, name string, conversation *uuid.UUID) openapi.ChannelGroup {
	t.Helper()
	group, err := s.Chat.CreateChannelGroup(t.Context(), s.who.AccountID, s.space.Id, s.member, openapi.ChannelGroupCreate{Name: name, ConversationId: conversation})
	if err != nil {
		t.Fatalf("group %s: %v", name, err)
	}
	return group
}

func (s *sidebar) put(t *testing.T, group openapi.ChannelGroup, conversation uuid.UUID, position *int) {
	t.Helper()
	if _, err := s.Chat.PutChannelGroupChannel(t.Context(), s.who.AccountID, s.space.Id, s.member, group.Id, conversation, openapi.ChannelGroupEntry{Position: position}); err != nil {
		t.Fatalf("put %s into %s: %v", s.names[conversation], group.Name, err)
	}
}

// shows compares the groups with want, written as "group: entry entry | group: …".
func (s *sidebar) shows(t *testing.T, what, want string) {
	t.Helper()
	list, err := s.Chat.ListChannelGroups(t.Context(), s.who.AccountID, s.space.Id, s.member)
	if err != nil {
		t.Fatal(err)
	}
	groups := make([]string, 0, len(list.Items))
	for _, group := range list.Items {
		text := group.Name + ":"
		for _, id := range group.ConversationIds {
			text += " " + s.names[id]
		}
		groups = append(groups, text)
	}
	if got := strings.Join(groups, " | "); got != want {
		t.Errorf("%s: %s, want %s", what, got, want)
	}
}

func TestAChannelGroupTakesChannelsAndDirectMessagesOfTheMember(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	adaMember, bobMember, cyMember := acme.Membership.MemberId, d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, cy).Id
	bot, err := d.Spaces.CreateBot(t.Context(), ada.Actor, acme.Id, openapi.BotCreate{Name: "deploy"})
	if err != nil {
		t.Fatal(err)
	}
	direct := func(members ...uuid.UUID) uuid.UUID {
		t.Helper()
		conversation, _, err := open(t, d, bob.Principal(), acme, members...)
		if err != nil {
			t.Fatal(err)
		}
		return conversation.Id
	}
	general, old := d.MainChannel(t, bob, acme).Id, d.Channel(t, bob, acme, "old")
	archived, etag := true, old.Etag
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, old.Id, &etag, openapi.ConversationUpdate{Archived: &archived}); err != nil {
		t.Fatal(err)
	}
	withAda, withBoth, withBot, notes := direct(adaMember), direct(adaMember, cyMember), direct(bot.Id), direct(bobMember)
	bobs := &sidebar{Domain: d, who: bob, space: acme, member: bobMember, names: map[uuid.UUID]string{
		general: "general", old.Id: "old", withAda: "ada", withBoth: "ada+cy", withBot: "deploy", notes: "notes",
	}}

	// Every kind goes in, in one order with the channels; without a place, last.
	work := bobs.group(t, "Work", &withAda)
	for _, conversation := range []uuid.UUID{general, old.Id, withBoth, withBot, notes} {
		bobs.put(t, work, conversation, nil)
	}
	bobs.shows(t, "every kind", "Work: ada general old ada+cy deploy notes")
	place := func(n int) *int { return &n }
	bobs.put(t, work, withAda, place(1))
	bobs.shows(t, "moved between two channels", "Work: general ada old ada+cy deploy notes")

	// One group at a time, for direct messages as for channels.
	team := bobs.group(t, "Team", nil)
	bobs.put(t, team, withBoth, nil)
	bobs.put(t, team, withAda, place(0))
	bobs.shows(t, "moved to another group", "Work: general old deploy notes | Team: ada ada+cy")
	bobs.group(t, "New", &notes)
	bobs.shows(t, "into a new group", "Work: general old deploy | Team: ada ada+cy | New: notes")
	if err := d.Chat.DeleteChannelGroupChannel(t.Context(), bob.AccountID, acme.Id, bobMember, team.Id, withAda); err != nil {
		t.Fatal(err)
	}
	bobs.shows(t, "taken out", "Work: general old deploy | Team: ada+cy | New: notes")
	if err := d.Chat.DeleteChannelGroup(t.Context(), bob.AccountID, acme.Id, bobMember, work.Id); err != nil {
		t.Fatal(err)
	}
	bobs.shows(t, "a group deleted", "Team: ada+cy | New: notes")

	// Ada's groups are her own, also for a conversation both are in.
	adas := &sidebar{Domain: d, who: ada, space: acme, member: adaMember, names: bobs.names}
	adas.group(t, "Bob", &withAda)
	bobs.shows(t, "after ada sorted the same direct message", "Team: ada+cy | New: notes")

	// Whoever leaves stays in the direct message, and it stays in the groups of the others. Their own groups go, and
	// coming back does not bring them back.
	bobs.put(t, team, withAda, nil)
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, cyMember, false); err != nil {
		t.Fatal(err)
	}
	bobs.shows(t, "after cy left the space", "Team: ada+cy ada | New: notes")
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, bobMember, false); err != nil {
		t.Fatal(err)
	}
	adas.shows(t, "after bob left the space", "Bob: ada")
	if n := d.Count(t, "select count(*) from channel_group_entries where space_id = $1 and member_id = $2", acme.Id, bobMember); n != 0 {
		t.Errorf("%d entries of bob are left", n)
	}
	d.Join(t, ada, acme, bob)
	bobs.shows(t, "after bob came back", "")
}

func TestAChannelGroupTakesNothingTheMemberDoesNotBelongTo(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember, cyMember := d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, cy).Id
	bobs := &sidebar{Domain: d, who: bob, space: acme, member: bobMember}
	mine := bobs.group(t, "Mine", nil)

	private := true
	secret, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: &private})
	if err != nil {
		t.Fatal(err)
	}
	gone := d.Channel(t, bob, acme, "gone")
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, gone.Id); err != nil {
		t.Fatal(err)
	}
	notes := own(t, d, cy, acme, cyMember)
	others, _, err := open(t, d, ada.Principal(), acme, cyMember)
	if err != nil {
		t.Fatal(err)
	}
	for what, conversation := range map[string]uuid.UUID{
		"a public channel not joined":       d.Channel(t, ada, acme, "open").Id,
		"a private channel of others":       secret.Id,
		"a deleted channel":                 gone.Id,
		"a direct message of others":        others.Id,
		"the chat of somebody else":         notes.Id,
		"a direct message of another space": own(t, d, eve, globex, globex.Membership.MemberId).Id,
		"nothing":                           uuid.New(),
	} {
		_, put := d.Chat.PutChannelGroupChannel(t.Context(), bob.AccountID, acme.Id, bobMember, mine.Id, conversation, openapi.ChannelGroupEntry{})
		_, create := d.Chat.CreateChannelGroup(t.Context(), bob.AccountID, acme.Id, bobMember, openapi.ChannelGroupCreate{Name: "New", ConversationId: &conversation})
		for how, err := range map[string]error{"put": put, "create a group with": create} {
			if !apptest.Refused(err, apierror.CodeNotFound) {
				t.Errorf("%s %s: %v, want it not to be found", how, what, err)
			}
		}
	}
	bobs.shows(t, "after refused changes", "Mine:")
}
