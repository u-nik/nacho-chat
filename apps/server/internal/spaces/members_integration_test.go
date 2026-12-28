//go:build integration

package spaces_test

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

// Whom the member list names when it is asked for the bots or for everybody else (docs/specification.md 3.15, 3.22).

// listed returns the names of the member list as who gets it under filter, one entry per page: it walks every cursor.
func listed(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, filter spaces.MemberFilter) []string {
	t.Helper()
	names, one := []string{}, 1
	var cursor *string
	for range 100 {
		list, err := d.Spaces.ListMembers(t.Context(), who.Actor, space.Id, filter, cursor, &one)
		if err != nil {
			t.Fatalf("%s lists the members: %v", who.Name, err)
		}
		if len(list.Items) > 1 {
			t.Fatalf("a page of one holds %d members", len(list.Items))
		}
		for _, member := range list.Items {
			names = append(names, member.Name)
		}
		if list.NextCursor == nil {
			return names
		}
		cursor = list.NextCursor
	}
	t.Fatal("the list of members does not end")
	return nil
}

func bot(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, name string) openapi.Bot {
	t.Helper()
	created, err := d.Spaces.CreateBot(t.Context(), who.Actor, space.Id, openapi.BotCreate{Name: name})
	if err != nil {
		t.Fatalf("bot %s: %v", name, err)
	}
	return created
}

func TestTheMemberListLeavesOutTheBotsOrNamesOnlyThem(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy, gus := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy"), d.Person(t, "gus")
	acme := d.Space(t, ada, "acme")
	bobMember, cyMember, gusMember := d.Join(t, ada, acme, bob), d.Join(t, ada, acme, cy), d.Join(t, ada, acme, gus)
	// By name the bots stand between the people, so that no page holds only the ones or the others by chance.
	backup, deploy := bot(t, d, ada, acme, "Backup"), bot(t, d, ada, acme, "Deploy")
	yes, no := true, false
	bots, others := spaces.MemberFilter{Bots: &yes}, spaces.MemberFilter{Bots: &no}
	expect := func(what string, who *apptest.Person, filter spaces.MemberFilter, want ...string) {
		t.Helper()
		if got := listed(t, d, who, acme, filter); !slices.Equal(got, want) {
			t.Errorf("%s: the list names %v, want %v", what, got, want)
		}
	}

	expect("without the filter", cy, spaces.MemberFilter{}, "Ada", "Backup", "Bob", "Cy", "Deploy", "Gus")
	expect("everybody else", cy, others, "Ada", "Bob", "Cy", "Gus")
	expect("only the bots", cy, bots, "Backup", "Deploy")

	// The filter narrows what the others leave: a bot holds the role Member and is active.
	member, active, b := openapi.RoleMember, openapi.ListMembersParamsStatusActive, "b"
	expect("members who are no bots", ada, spaces.MemberFilter{Bots: &no, Role: &member}, "Bob", "Cy", "Gus")
	expect("members who are bots", ada, spaces.MemberFilter{Bots: &yes, Role: &member}, "Backup", "Deploy")
	expect("a name among the others", ada, spaces.MemberFilter{Bots: &no, Query: &b}, "Bob")
	expect("a name among the bots", ada, spaces.MemberFilter{Bots: &yes, Query: &b}, "Backup")
	deactivated := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, bobMember.Id, openapi.MemberUpdate{Status: &deactivated}); err != nil {
		t.Fatalf("deactivate bob: %v", err)
	}
	expect("with somebody deactivated", ada, others, "Ada", "Bob", "Cy", "Gus")
	expect("the active ones of the others", ada, spaces.MemberFilter{Bots: &no, Status: &active}, "Ada", "Cy", "Gus")

	// Whom one may still add to a channel, and who belongs to it.
	news := d.Channel(t, cy, acme, "news")
	for name, id := range map[string]uuid.UUID{"gus": gusMember.Id, "the bot": deploy.Id} {
		if _, _, err := d.Chat.AddConversationMember(t.Context(), cy.Principal(), acme.Id, news.Id, id); err != nil {
			t.Fatalf("add %s to the channel: %v", name, err)
		}
	}
	expect("the bots outside a channel", cy, spaces.MemberFilter{Bots: &yes, Outside: &news.Id}, "Backup")
	expect("the bots inside a channel", cy, spaces.MemberFilter{Bots: &yes, Inside: &news.Id}, "Deploy")
	expect("the others inside a channel", cy, spaces.MemberFilter{Bots: &no, Inside: &news.Id}, "Cy", "Gus")

	// A guest sees whoever shares a conversation with them, and the filter shows no more of the bots than that.
	role(t, d, ada, acme, gusMember, openapi.RoleGuest)
	expect("a guest without the filter", gus, spaces.MemberFilter{}, "Cy", "Deploy", "Gus")
	expect("a guest and everybody else", gus, others, "Cy", "Gus")
	expect("a guest and the bots", gus, bots, "Deploy")

	// A removed bot is in no list, like a removed person.
	if err := d.Spaces.RemoveBot(t.Context(), ada.Actor, acme.Id, backup.Id); err != nil {
		t.Fatalf("remove the bot: %v", err)
	}
	expect("after a bot was removed", cy, bots, "Deploy")
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, cyMember.Id, false); err != nil {
		t.Fatalf("remove cy: %v", err)
	}
	expect("after a person was removed", ada, others, "Ada", "Bob", "Gus")

	// Nobody from outside the space learns of either.
	eve := d.Person(t, "eve")
	d.Space(t, eve, "globex")
	for name, filter := range map[string]spaces.MemberFilter{"the bots": bots, "everybody else": others} {
		if _, err := d.Spaces.ListMembers(t.Context(), eve.Actor, acme.Id, filter, nil, nil); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("somebody of another space lists %s: %v", name, err)
		}
	}
}
