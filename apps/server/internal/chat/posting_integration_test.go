//go:build integration

package chat_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
)

// Who may post in a channel (docs/specification.md 3.5): who decides it and whom a channel names. That every way to write
// follows it, and the routes, have their tests in internal/api.

// restrict lets only certain people post in a channel, or everybody again.
func restrict(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, posting, replies bool) (openapi.Conversation, error) {
	t.Helper()
	current := d.Conversation(t, who, space, conversation)
	return d.Chat.UpdateConversation(t.Context(), who.Principal(), space.Id, conversation, &current.Etag,
		openapi.ConversationUpdate{PostingRestricted: &posting, RepliesRestricted: &replies})
}

func mustRestrict(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, posting, replies bool) openapi.Conversation {
	t.Helper()
	changed, err := restrict(t, d, who, space, conversation, posting, replies)
	if err != nil {
		t.Fatalf("%s decides who may post: %v", who.Name, err)
	}
	return changed
}

func name(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, member uuid.UUID) {
	t.Helper()
	if _, err := d.Chat.AddChannelPoster(t.Context(), who.Principal(), space.Id, conversation, member); err != nil {
		t.Fatalf("%s names who may post: %v", who.Name, err)
	}
}

func put(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation, member uuid.UUID) {
	t.Helper()
	if _, _, err := d.Chat.AddConversationMember(t.Context(), who.Principal(), space.Id, conversation, member); err != nil {
		t.Fatalf("%s adds a member to the channel: %v", who.Name, err)
	}
}

// rights returns what who may do in the channel, as it tells them.
func rights(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID) (posts, replies bool) {
	t.Helper()
	own := d.Conversation(t, who, space, conversation).Membership
	if own == nil || own.CanPost == nil || own.CanReply == nil {
		t.Fatalf("%s learns nothing about posting: %+v", who.Name, own)
	}
	return *own.CanPost, *own.CanReply
}

func as(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, member uuid.UUID, role openapi.Role) {
	t.Helper()
	if _, err := d.Spaces.UpdateMember(t.Context(), who.Actor, space.Id, member, openapi.MemberUpdate{Role: &role}); err != nil {
		t.Fatalf("%s gives a role: %v", who.Name, err)
	}
}

// Owners and admins of the channel decide who posts there, and the member who created it, as they rename it; nobody does
// from outside, and nobody in a conversation that is no channel.
func TestWhoDecidesWhoMayPostInAChannel(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, abe, cleo, mia, gus := d.Person(t, "ada"), d.Person(t, "abe"), d.Person(t, "cleo"), d.Person(t, "mia"), d.Person(t, "gus")
	acme := d.Space(t, ada, "acme")
	abeMember, cleoMember := d.Join(t, ada, acme, abe), d.Join(t, ada, acme, cleo)
	miaMember, gusMember := d.Join(t, ada, acme, mia), d.Join(t, ada, acme, gus)
	as(t, d, ada, acme, abeMember.Id, openapi.RoleAdmin)
	news := d.Channel(t, cleo, acme, "news")
	put(t, d, cleo, acme, news.Id, miaMember.Id)
	put(t, d, cleo, acme, news.Id, gusMember.Id)
	as(t, d, ada, acme, gusMember.Id, openapi.RoleGuest)

	decides := func(who *apptest.Person, conversation uuid.UUID) map[string]error {
		current := d.Conversation(t, who, acme, conversation)
		yes := true
		_, posting := d.Chat.UpdateConversation(t.Context(), who.Principal(), acme.Id, conversation, &current.Etag, openapi.ConversationUpdate{PostingRestricted: &yes})
		current = d.Conversation(t, who, acme, conversation)
		_, replies := d.Chat.UpdateConversation(t.Context(), who.Principal(), acme.Id, conversation, &current.Etag, openapi.ConversationUpdate{RepliesRestricted: &yes})
		_, naming := d.Chat.AddChannelPoster(t.Context(), who.Principal(), acme.Id, conversation, miaMember.Id)
		return map[string]error{
			"restricts posting": posting, "restricts replies": replies, "names somebody": naming,
			"takes a name back": d.Chat.RemoveChannelPoster(t.Context(), who.Principal(), acme.Id, conversation, miaMember.Id),
		}
	}
	refused := func(name string, who *apptest.Person, conversation uuid.UUID) {
		t.Helper()
		before := d.Conversation(t, who, acme, conversation)
		entries := d.Count(t, "select count(*) from audit_events")
		for what, err := range decides(who, conversation) {
			if !apptest.Refused(err, apierror.CodeForbidden) {
				t.Errorf("%s %s: %v", name, what, err)
			}
		}
		if after := d.Conversation(t, who, acme, conversation); after.Etag != before.Etag || *after.PostingRestricted || *after.RepliesRestricted {
			t.Errorf("%s changed the channel: %+v", name, after)
		}
		if got := d.Count(t, "select count(*) from audit_events"); got != entries {
			t.Errorf("%s left %d entries in the audit log", name, got-entries)
		}
	}
	refused("a member", mia, news.Id)
	refused("a guest", gus, news.Id)
	refused("an admin from outside", abe, news.Id)
	refused("the owner from outside", ada, news.Id)
	own, _, err := d.Chat.OpenDirectConversation(t.Context(), ada.Principal(), acme.Id, openapi.DirectConversationOpen{MemberIds: []uuid.UUID{miaMember.Id}})
	if err != nil {
		t.Fatal(err)
	}
	for what, err := range decides(ada, own.Id) {
		if err == nil {
			t.Errorf("the owner %s in a direct conversation", what)
		}
	}

	put(t, d, cleo, acme, news.Id, abeMember.Id)
	for name, who := range map[string]*apptest.Person{"whoever created the channel": cleo, "an admin who belongs to it": abe} {
		for what, err := range decides(who, news.Id) {
			if err != nil {
				t.Errorf("%s %s: %v", name, what, err)
			}
		}
		mustRestrict(t, d, who, acme, news.Id, false, false)
	}

	// Whoever created it posts there themselves only by name: the role decides, not who made the channel.
	mustRestrict(t, d, cleo, acme, news.Id, true, false)
	if posts, _ := rights(t, d, cleo, acme, news.Id); posts {
		t.Error("whoever created the channel posts there without being named")
	}
	name(t, d, cleo, acme, news.Id, cleoMember.Id)
	if posts, _ := rights(t, d, cleo, acme, news.Id); !posts {
		t.Error("whoever created the channel does not post there after naming themselves")
	}
	// Nobody outside the channel is named, and nothing changes in an archived one.
	if _, err := d.Chat.AddChannelPoster(t.Context(), abe.Principal(), acme.Id, news.Id, acme.Membership.MemberId); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("naming somebody who is not in the channel: %v", err)
	}
	archive(t, d, abe, acme, news.Id)
	if _, err := d.Chat.AddChannelPoster(t.Context(), abe.Principal(), acme.Id, news.Id, miaMember.Id); !apptest.Refused(err, apierror.CodeConversationArchived) {
		t.Errorf("naming somebody in an archived channel: %v", err)
	}
	if _, err := restrict(t, d, abe, acme, news.Id, false, false); !apptest.Refused(err, apierror.CodeConversationArchived) {
		t.Errorf("deciding who posts in an archived channel: %v", err)
	}
}

// The main channel and the default channels may be restricted as well. Names outlast the setting, but not the membership,
// and a role that changes changes who posts.
func TestTheNamesOfAChannelOutlastTheSettingButNotTheMembership(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, mia, bob := d.Person(t, "ada"), d.Person(t, "mia"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	miaMember, bobMember := d.Join(t, ada, acme, mia), d.Join(t, ada, acme, bob)
	general, news := d.MainChannel(t, ada, acme), d.Channel(t, ada, acme, "news")
	put(t, d, ada, acme, news.Id, miaMember.Id)
	put(t, d, ada, acme, news.Id, bobMember.Id)
	standard := true
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, news.Id, &news.Etag, openapi.ConversationUpdate{Default: &standard}); err != nil {
		t.Fatal(err)
	}
	may := func(what string, who *apptest.Person, conversation uuid.UUID, posts, replies bool) {
		t.Helper()
		if gotPosts, gotReplies := rights(t, d, who, acme, conversation); gotPosts != posts || gotReplies != replies {
			t.Errorf("%s: %s posts = %t and replies = %t, want %t and %t", what, who.Name, gotPosts, gotReplies, posts, replies)
		}
	}

	for _, channel := range []openapi.Conversation{general, news} {
		mustRestrict(t, d, ada, acme, channel.Id, true, true)
		may("restricted", ada, channel.Id, true, true)
		may("restricted", mia, channel.Id, false, false)
	}

	name(t, d, ada, acme, news.Id, miaMember.Id)
	may("named", mia, news.Id, true, true)
	may("named in another channel", mia, general.Id, false, false)
	mustRestrict(t, d, ada, acme, news.Id, false, true)
	may("open again", bob, news.Id, true, true)
	mustRestrict(t, d, ada, acme, news.Id, true, true)
	may("restricted again", mia, news.Id, true, true)
	may("restricted again", bob, news.Id, false, false)

	// Whoever leaves and comes back is a member like any other.
	if err := d.Chat.RemoveConversationMember(t.Context(), mia.Principal(), acme.Id, news.Id, miaMember.Id); err != nil {
		t.Fatal(err)
	}
	put(t, d, ada, acme, news.Id, miaMember.Id)
	may("back again", mia, news.Id, false, false)

	as(t, d, ada, acme, bobMember.Id, openapi.RoleAdmin)
	may("an admin now", bob, news.Id, true, true)
	as(t, d, ada, acme, bobMember.Id, openapi.RoleMember)
	may("no admin any more", bob, news.Id, false, false)
	// A name given to somebody who manages the space counts once they no longer do.
	name(t, d, ada, acme, news.Id, bobMember.Id)
	may("named", bob, news.Id, true, true)

	// The log says what changed, whom the channel names, and nothing twice.
	name(t, d, ada, acme, news.Id, bobMember.Id)
	for range 2 {
		if err := d.Chat.RemoveChannelPoster(t.Context(), ada.Principal(), acme.Id, news.Id, bobMember.Id); err != nil {
			t.Fatal(err)
		}
	}
	for action, want := range map[string]int{"channel.poster_added": 2, "channel.poster_removed": 1} {
		if got := d.Count(t, "select count(*) from audit_events where space_id = $1 and action = $2 and target_id = $3", acme.Id, action, news.Id); got != want {
			t.Errorf("%d entries %s, want %d", got, action, want)
		}
	}
	if got := d.Count(t, `select count(*) from audit_events where action = 'channel.poster_removed' and data->>'member' = $1`, bobMember.Id); got != 1 {
		t.Errorf("%d entries name Bob", got)
	}
	var fields []string
	rows, err := d.Owner(t).Query(t.Context(), "select data->'changed' from audit_events where action = 'channel.updated' and target_id = $1 order by id", news.Id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var changed []string
		if err := rows.Scan(&changed); err != nil {
			t.Fatal(err)
		}
		fields = append(fields, strings.Join(changed, "+"))
	}
	if want := []string{"default", "postingRestricted+repliesRestricted", "postingRestricted", "postingRestricted"}; !slices.Equal(fields, want) {
		t.Errorf("the log says %v changed, want %v", fields, want)
	}
}

// A restricted channel is not shared and a shared one not restricted; an invitation that was open when the channel was
// restricted opens nothing until it is not restricted any more (docs/specification.md 3.27).
func TestAChannelIsEitherSharedOrRestricted(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve := d.Person(t, "ada"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	news := d.Channel(t, ada, acme, "news")
	mustRestrict(t, d, ada, acme, news.Id, true, false)
	if _, err := d.Chat.CreateChannelInvitation(t.Context(), ada.Principal(), acme.Id, news.Id); !apptest.Refused(err, apierror.CodeChannelShared) {
		t.Errorf("sharing a restricted channel: %v", err)
	}

	mustRestrict(t, d, ada, acme, news.Id, false, false)
	invitation, err := d.Chat.CreateChannelInvitation(t.Context(), ada.Principal(), acme.Id, news.Id)
	if err != nil {
		t.Fatal(err)
	}
	_, token, _ := strings.Cut(*invitation.Url, "/channel-invitations/")
	accept := func() error {
		_, err := d.Chat.AcceptChannelInvitation(t.Context(), eve.Principal(), globex.Id, openapi.SharedChannelCreate{Token: token, Name: "acme-news", MemberIds: []uuid.UUID{}})
		return err
	}
	mustRestrict(t, d, ada, acme, news.Id, true, false)
	if err := accept(); err == nil {
		t.Error("the invitation of a channel restricted since then opened it")
	}
	mustRestrict(t, d, ada, acme, news.Id, false, false)
	if err := accept(); err != nil {
		t.Fatalf("the invitation of a channel in which everybody may post: %v", err)
	}
	d.StartWorker(t)
	apptest.Eventually(t, "the channel is shared", func() bool { return d.Conversation(t, ada, acme, news.Id).Shared != nil })
	if _, err := restrict(t, d, ada, acme, news.Id, true, false); !apptest.Refused(err, apierror.CodeChannelShared) {
		t.Errorf("restricting a shared channel: %v", err)
	}
	if got := d.Conversation(t, ada, acme, news.Id); *got.PostingRestricted {
		t.Errorf("the shared channel is restricted: %+v", got)
	}
}

// A channel restricted between the acceptance of its invitation and the job that links the two sides is not shared.
func TestAChannelRestrictedBeforeItIsLinkedIsNotShared(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve := d.Person(t, "ada"), d.Person(t, "eve")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	news := d.Channel(t, ada, acme, "news")
	invitation, err := d.Chat.CreateChannelInvitation(t.Context(), ada.Principal(), acme.Id, news.Id)
	if err != nil {
		t.Fatal(err)
	}
	_, token, _ := strings.Cut(*invitation.Url, "/channel-invitations/")
	accepted, err := d.Chat.AcceptChannelInvitation(t.Context(), eve.Principal(), globex.Id, openapi.SharedChannelCreate{Token: token, Name: "acme-news", MemberIds: []uuid.UUID{}})
	if err != nil {
		t.Fatal(err)
	}
	mustRestrict(t, d, ada, acme, news.Id, true, false)
	d.StartWorker(t)
	apptest.Eventually(t, "the other side learns that nothing is shared", func() bool {
		return d.Conversation(t, eve, globex, accepted.Conversation.Id).Shared == nil
	})
	if got := d.Conversation(t, ada, acme, news.Id); got.Shared != nil || !*got.PostingRestricted {
		t.Errorf("the restricted channel: %+v", got)
	}
}
