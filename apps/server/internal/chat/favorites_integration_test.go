//go:build integration

package chat_test

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
)

// Favorites (docs/specification.md 3.24): the star a member gives a conversation, for themselves alone. Who hears of it,
// and the routes, have their tests in internal/api.

func star(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversations ...uuid.UUID) {
	t.Helper()
	for _, conversation := range conversations {
		if err := d.Chat.SetFavorite(t.Context(), who.AccountID, space.Id, conversation, true); err != nil {
			t.Fatalf("%s gives %s a star: %v", who.Name, conversation, err)
		}
	}
}

// wantFavorites checks which conversations of the list of who carry a star, and that each alone says the same.
func wantFavorites(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, when string, want ...uuid.UUID) {
	t.Helper()
	list, err := d.Chat.ListConversations(t.Context(), who.Principal(), space.Id, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	starred := map[uuid.UUID]bool{}
	for _, id := range want {
		starred[id] = true
	}
	for _, conversation := range list.Items {
		alone := membership(t, d, who, space, conversation.Id)
		if conversation.Membership.Favorite == nil || alone.Favorite == nil || *conversation.Membership.Favorite != *alone.Favorite {
			t.Errorf("%s: the list of %s and %s alone say different things about its star", when, who.Name, conversation.Id)
			continue
		}
		if *alone.Favorite != starred[conversation.Id] {
			t.Errorf("%s: %s %q is a favorite of %s = %t", when, conversation.Kind, conversation.Name, who.Name, *alone.Favorite)
		}
		delete(starred, conversation.Id)
	}
	for id := range starred {
		t.Errorf("%s: %s is missing from the list of %s", when, id, who.Name)
	}
}

// Everything a member belongs to can be a favorite, archived channels included, and nobody else sees it: neither the
// others in it nor the owner.
func TestAFavoriteBelongsToWhoeverMarkedIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, gus := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "gus")
	acme := d.Space(t, ada, "acme")
	adaMember, bobMember, gusMember := acme.Membership.MemberId, d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, gus).Id
	general, plans := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "plans")
	put(t, d, ada, acme, plans.Id, bobMember)
	private := true
	secret, err := d.Chat.CreateChannel(t.Context(), bob.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: &private})
	if err != nil {
		t.Fatal(err)
	}
	notes := own(t, d, bob, acme, bobMember)
	direct, _, err := open(t, d, bob.Principal(), acme, adaMember)
	if err != nil {
		t.Fatal(err)
	}
	group, _, err := open(t, d, bob.Principal(), acme, adaMember, gusMember)
	if err != nil {
		t.Fatal(err)
	}

	wantFavorites(t, d, bob, acme, "at first")
	star(t, d, bob, acme, general.Id, plans.Id, secret.Id, notes.Id, direct.Id, group.Id)
	archived := true
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, plans.Id, &plans.Etag, openapi.ConversationUpdate{Archived: &archived}); err != nil {
		t.Fatal(err)
	}
	wantFavorites(t, d, bob, acme, "with everything marked", general.Id, plans.Id, secret.Id, notes.Id, direct.Id, group.Id)
	wantFavorites(t, d, ada, acme, "while they are Bob's")
	wantFavorites(t, d, gus, acme, "while they are Bob's")
	browsed, err := d.Chat.ListChannels(t.Context(), bob.Principal(), acme.Id, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, channel := range browsed.Items {
		if channel.Membership == nil || channel.Membership.Favorite == nil || !*channel.Membership.Favorite {
			t.Errorf("the list of all channels does not show the star of %s", channel.Name)
		}
	}

	// An archived channel takes no messages, but the star is no message.
	for _, conversation := range []uuid.UUID{plans.Id, direct.Id} {
		if err := d.Chat.SetFavorite(t.Context(), bob.AccountID, acme.Id, conversation, false); err != nil {
			t.Errorf("Bob takes a star back: %v", err)
		}
	}
	wantFavorites(t, d, bob, acme, "after two were taken back", general.Id, secret.Id, notes.Id, group.Id)

	// A guest marks what they belong to like everybody else.
	as(t, d, ada, acme, gusMember, openapi.RoleGuest)
	star(t, d, gus, acme, group.Id)
	wantFavorites(t, d, gus, acme, "as a guest", group.Id)
	wantFavorites(t, d, bob, acme, "after a guest marked one", general.Id, secret.Id, notes.Id, group.Id)
}

// Whoever is not in a conversation has no star to give it, nor one to take back.
func TestOnlyAMemberOfAConversationMarksIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	bobMember := d.Join(t, ada, acme, bob).Id
	general, public := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "public")
	private := true
	secret, err := d.Chat.CreateChannel(t.Context(), ada.Principal(), acme.Id, openapi.ChannelCreate{Name: "secret", Private: &private})
	if err != nil {
		t.Fatal(err)
	}
	notes := own(t, d, bob, acme, bobMember)
	star(t, d, ada, acme, general.Id, public.Id, secret.Id)

	for _, attempt := range []struct {
		name         string
		who          *apptest.Person
		space        openapi.Space
		conversation uuid.UUID
		code         apierror.Code
	}{
		{"a public channel Bob has not joined", bob, acme, public.Id, apierror.CodeForbidden},
		{"a private channel of others", bob, acme, secret.Id, apierror.CodeNotFound},
		{"the own chat of a member, for an owner", ada, acme, notes.Id, apierror.CodeNotFound},
		{"a conversation there is not", bob, acme, uuid.New(), apierror.CodeNotFound},
		{"another space", eve, acme, general.Id, apierror.CodeNotFound},
		{"a channel of another space in one's own", eve, globex, general.Id, apierror.CodeNotFound},
	} {
		for _, favorite := range []bool{true, false} {
			if err := d.Chat.SetFavorite(t.Context(), attempt.who.AccountID, attempt.space.Id, attempt.conversation, favorite); !apptest.Refused(err, attempt.code) {
				t.Errorf("%s, favorite = %t: %v, want %s", attempt.name, favorite, err, attempt.code)
			}
		}
	}
	if n := d.Count(t, "select count(*) from conversation_members where favorite"); n != 3 {
		t.Errorf("%d stars after what was refused, want the three of Ada", n)
	}
}

// Leaving a channel, being removed from it and its deletion take the star along; whoever comes back starts without.
func TestAStarGoesWithItsChannel(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobMember := d.Join(t, ada, acme, bob).Id
	left, removed, doomed := d.Channel(t, ada, acme, "left"), d.Channel(t, ada, acme, "removed"), d.Channel(t, ada, acme, "doomed")
	for _, channel := range []uuid.UUID{left.Id, removed.Id, doomed.Id} {
		put(t, d, ada, acme, channel, bobMember)
		star(t, d, bob, acme, channel)
	}
	star(t, d, ada, acme, left.Id)

	if err := d.Chat.RemoveConversationMember(t.Context(), bob.Principal(), acme.Id, left.Id, bobMember); err != nil {
		t.Fatal(err)
	}
	if err := d.Chat.RemoveConversationMember(t.Context(), ada.Principal(), acme.Id, removed.Id, bobMember); err != nil {
		t.Fatal(err)
	}
	if err := d.Chat.DeleteConversation(t.Context(), ada.Principal(), acme.Id, doomed.Id); err != nil {
		t.Fatal(err)
	}
	wantFavorites(t, d, bob, acme, "after all three went")
	if err := d.Chat.SetFavorite(t.Context(), bob.AccountID, acme.Id, doomed.Id, true); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a star for a deleted channel: %v", err)
	}
	put(t, d, ada, acme, left.Id, bobMember)
	put(t, d, ada, acme, removed.Id, bobMember)
	wantFavorites(t, d, bob, acme, "back in the channels")
	wantFavorites(t, d, ada, acme, "who stayed", left.Id)
}

// Being deactivated keeps the stars; whoever leaves the space or is removed loses all of them, also those of direct
// messages, whose member they stay. Of a direct message with somebody who is gone, the star of the other stays.
func TestTheStarsGoWithTheMembership(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	for name, leaving := range map[string]struct{ who, by *apptest.Person }{"leaves": {bob, bob}, "is removed": {cy, ada}} {
		member := d.Join(t, ada, acme, leaving.who).Id
		notes := own(t, d, leaving.who, acme, member)
		direct, _, err := open(t, d, ada.Principal(), acme, member)
		if err != nil {
			t.Fatal(err)
		}
		channel := d.Channel(t, leaving.who, acme, "of-"+strings.ToLower(leaving.who.Name))
		star(t, d, leaving.who, acme, direct.Id, general.Id, notes.Id, channel.Id)
		star(t, d, ada, acme, direct.Id)

		deactivated, active := openapi.MemberUpdateStatusDeactivated, openapi.MemberUpdateStatusActive
		if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, member, openapi.MemberUpdate{Status: &deactivated}); err != nil {
			t.Fatal(err)
		}
		if err := d.Chat.SetFavorite(t.Context(), leaving.who.AccountID, acme.Id, general.Id, false); !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("whoever is deactivated takes a star back: %v", err)
		}
		if !*membership(t, d, ada, acme, direct.Id).Favorite {
			t.Error("the star of a direct message goes when the other is deactivated")
		}
		if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, member, openapi.MemberUpdate{Status: &active}); err != nil {
			t.Fatal(err)
		}
		wantFavorites(t, d, leaving.who, acme, "after being deactivated and back", direct.Id, general.Id, notes.Id, channel.Id)

		if err := d.Spaces.RemoveMember(t.Context(), leaving.by.Actor, acme.Id, member, false); err != nil {
			t.Fatal(err)
		}
		if n := d.Count(t, "select count(*) from conversation_members where member_id = $1 and favorite", member); n != 0 {
			t.Errorf("whoever %s keeps %d stars", name, n)
		}
		if n := d.Count(t, "select count(*) from conversation_members where member_id = $1", member); n != 2 {
			t.Errorf("whoever %s stays in %d conversations, want the two direct ones", name, n)
		}
		d.Join(t, ada, acme, leaving.who)
		wantFavorites(t, d, leaving.who, acme, "for whoever "+name+" and comes back")
		if !*membership(t, d, ada, acme, direct.Id).Favorite {
			t.Errorf("the star of the other goes when somebody %s", name)
		}
	}
}

// Whoever is removed leaves no star behind, also not one that is being given at that moment: in a direct message only
// the lock of the member keeps the two apart. With it, the star waits for the removal and then marks nothing.
func TestMarkingDuringTheRemovalLeavesNoStar(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	member := d.Join(t, ada, acme, bob).Id
	direct, _, err := open(t, d, bob.Principal(), acme, acme.Membership.MemberId)
	if err != nil {
		t.Fatal(err)
	}
	remover := d.Database.Owner(t)
	tx, err := remover.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "update memberships set status = 'removed', ended_at = now() where id = $1", member); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- d.Chat.SetFavorite(context.Background(), bob.AccountID, acme.Id, direct.Id, true) }()
	apptest.Eventually(t, "the star waiting for the removal", func() bool {
		return d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", remover.PgConn().PID()) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a star during the removal: %v, want not found", err)
	}
	if n := d.Count(t, "select count(*) from conversation_members where favorite"); n != 0 {
		t.Errorf("%d stars of a removed member are left", n)
	}
}

// The removal itself and stars in several conversations at once: whichever comes first, nothing fails but the star that
// comes too late.
func TestMarkingAndRemovingAtTheSameTime(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := d.Person(t, "ada")
	acme := d.Space(t, ada, "acme")
	general := d.MainChannel(t, ada, acme)
	for i := range 6 {
		bob := d.Person(t, fmt.Sprintf("bob%d", i))
		member := d.Join(t, ada, acme, bob).Id
		notes := own(t, d, bob, acme, member)
		direct, _, err := open(t, d, bob.Principal(), acme, acme.Membership.MemberId)
		if err != nil {
			t.Fatal(err)
		}
		conversations := []uuid.UUID{direct.Id, general.Id, notes.Id}
		marked := make(chan error)
		for _, conversation := range conversations {
			go func() { marked <- d.Chat.SetFavorite(t.Context(), bob.AccountID, acme.Id, conversation, true) }()
		}
		if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, member, false); err != nil {
			t.Errorf("remove: %v", err)
		}
		for range conversations {
			if err := <-marked; err != nil && !apptest.Refused(err, apierror.CodeNotFound) && !apptest.Refused(err, apierror.CodeForbidden) {
				t.Errorf("marking at the same time: %v", err)
			}
		}
	}
	if n := d.Count(t, "select count(*) from conversation_members where favorite"); n != 0 {
		t.Errorf("%d stars of removed members are left", n)
	}
}
