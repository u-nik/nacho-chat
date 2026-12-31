//go:build integration

package api_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/jsonstream"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// exported fetches an export, checks that it comes as a file to save and decodes it; a field the
// description does not know fails the test.
func exported[T any](t *testing.T, a *app, who *person, path, name string) T {
	t.Helper()
	value, _ := exportedWithBody[T](t, a, who, path, name)
	return value
}

// exportedWithBody is exported with the file as it arrived, for what the type does not know.
func exportedWithBody[T any](t *testing.T, a *app, who *person, path, name string) (T, []byte) {
	t.Helper()
	got := a.call(t, who, http.MethodGet, path, nil)
	value := into[T](t, got, http.StatusOK)
	disposition, params, err := mime.ParseMediaType(got.header.Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || !regexp.MustCompile(`^`+name+`-\d{4}-\d{2}-\d{2}\.json$`).MatchString(params["filename"]) {
		t.Errorf("Content-Disposition %q, want an attachment named %s-<date>.json", got.header.Get("Content-Disposition"), name)
	}
	if kind := got.header.Get("Content-Type"); kind != "application/json" {
		t.Errorf("Content-Type %q", kind)
	}
	return value, got.body
}

func exportedBodies(messages []openapi.ExportedMessage) []string {
	found := []string{}
	for _, message := range messages {
		if !strings.HasPrefix(message.Body, "bulk ") {
			found = append(found, message.Body)
		}
	}
	return found
}

func byBody(t *testing.T, messages []openapi.ExportedMessage, body string) openapi.ExportedMessage {
	t.Helper()
	for _, message := range messages {
		if message.Body == body {
			return message
		}
	}
	t.Fatalf("no message %q in the export", body)
	return openapi.ExportedMessage{}
}

// inTimeOrder checks that the messages come by id, each once: the pages follow each other without gaps.
func inTimeOrder(t *testing.T, messages []openapi.ExportedMessage) {
	t.Helper()
	for i := 1; i < len(messages); i++ {
		if strings.Compare(messages[i-1].Id.String(), messages[i].Id.String()) >= 0 {
			t.Fatalf("message %d (%s) does not come after %s", i, messages[i].Id, messages[i-1].Id)
		}
	}
}

// bulk writes n messages of author into a conversation directly, numbered after what is there.
func (a *app) bulk(t *testing.T, space openapi.Space, conversation, author uuid.UUID, n int) {
	t.Helper()
	a.sql(t, `insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body)
		select $1, uuidv7(), $2, 100000 + g, $3, gen_random_uuid(), 'bulk ' || g
		from generate_series(1, $4::int) g`, space.Id, conversation, author, n)
}

// The information about an account holds what Nacho stores about the person: profile, picture, sessions and,
// in every space where the account is an active member, the membership and what it wrote, with its own
// reactions and pins. What others wrote and spaces it does not belong to stay out (docs/specification.md 4.3).
func TestTheAccountExportHoldsWhatTheAccountIsAndWrote(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.space(t, bob, "beta")
	if got := a.setPicture(t, ada, "/api/v1/account/avatar", pngOf(t, 64, 64)); got.status != http.StatusOK {
		t.Fatalf("avatar: status %d, body %q", got.status, got.body)
	}
	inAcme := into[openapi.Member](t, a.setPicture(t, ada, memberPath(acme, acme.Membership.MemberId)+"/avatar", pngOf(t, 48, 48)), http.StatusOK)
	profile, _ := a.account(t, ada)
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"emojiSkinTone": "light", "colorScheme": "dark", "showLocalTime": false, "showSeen": false}, ifMatch(profile.Etag)); got.status != http.StatusOK {
		t.Fatalf("skin tone: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, acme.Membership.MemberId), object{"colors": plum, "title": "Design", "phone": "555 0100"}); got.status != http.StatusOK {
		t.Fatalf("colors, title and phone: status %d, body %q", got.status, got.body)
	}
	seen := into[openapi.ActivityVisit](t, a.call(t, ada, http.MethodPut, spacePath(acme, "/activity/visit"), object{"visitedAt": time.Now()}), http.StatusOK)
	a.openToApps(t, acme, true)
	for _, who := range []*person{ada, bob} {
		a.connected(t, who, false, acme)
	}
	general := a.mainChannel(t, ada, acme)
	hello := a.say(t, ada, acme, general.Id, "hello")
	hi := a.say(t, bob, acme, general.Id, "hi")
	answer := a.reply(t, ada, acme, general.Id, hi.Id, "a reply")
	oops := a.say(t, ada, acme, general.Id, "oops")
	// Ada pins her own message, Bob's and one she deletes; Bob pins hers.
	for _, pin := range []struct {
		who     *person
		message uuid.UUID
	}{{ada, hello.Id}, {ada, hi.Id}, {ada, oops.Id}, {bob, answer.Id}} {
		if got := a.call(t, pin.who, http.MethodPut, pinPath(acme, general.Id, pin.message), nil); got.status != http.StatusOK {
			t.Fatalf("pin: status %d, body %q", got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, oops.Id), nil); got.status >= 300 {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	// The pin a pod of the previous release leaves behind on a message it deletes.
	a.sql(t, `insert into pinned_messages (space_id, conversation_id, message_id, pinned_by) values ($1, $2, $3, $4)`,
		acme.Id, general.Id, oops.Id, acme.Membership.MemberId)
	for _, reaction := range []struct {
		who     *person
		message uuid.UUID
		emoji   string
	}{{bob, hello.Id, "👍"}, {ada, hi.Id, "🎉"}} {
		if got := a.call(t, reaction.who, http.MethodPut, reactionPath(acme, general.Id, reaction.message, reaction.emoji), nil); got.status != http.StatusOK {
			t.Fatalf("react: status %d, body %q", got.status, got.body)
		}
	}
	// Ada wrote in a private channel and left it since: what she wrote is hers, the channel no longer.
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	inside := a.say(t, ada, acme, secret.Id, "inside")
	if got := a.call(t, ada, http.MethodPut, pinPath(acme, secret.Id, inside.Id), nil); got.status != http.StatusOK {
		t.Fatalf("pin: status %d, body %q", got.status, got.body)
	}
	a.call(t, ada, http.MethodPut, conversationMemberPath(acme, secret.Id, bobMember.Id), nil)
	if got := a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, secret.Id, acme.Membership.MemberId), nil); got.status >= 300 {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	// Ada adds links where she still is and in the channel she left; Bob changes hers and adds one of his own.
	link := a.addLink(t, ada, acme, general.Id, object{"title": "Plan", "url": "https://plan.example.com", "emoji": "📌"})
	if got := a.call(t, bob, http.MethodPatch, linkPath(acme, general.Id, link.Id), object{"title": "The plan"}, ifMatch(link.Etag)); got.status != http.StatusOK {
		t.Fatalf("change the link: status %d, body %q", got.status, got.body)
	}
	a.addLink(t, bob, acme, general.Id, object{"title": "Bob's", "url": "https://bob.example.com"})
	a.sql(t, `insert into conversation_links (space_id, id, conversation_id, title, url, position, created_by)
		values ($1, gen_random_uuid(), $2, 'Inside', 'https://inside.example.com', 0, $3)`, acme.Id, secret.Id, acme.Membership.MemberId)
	// Reactions from before they had a key, under both spellings of one emoji: Bob's picture first, then Ada's
	// plain heart and her picture. The export reads them as the history does, as one emoji and Ada once.
	for i, old := range []struct {
		member uuid.UUID
		emoji  string
	}{{bobMember.Id, "❤\ufe0f"}, {acme.Membership.MemberId, "❤"}, {acme.Membership.MemberId, "❤\ufe0f"}} {
		a.sql(t, `insert into reactions (space_id, message_id, emoji, member_id, created_at)
			values ($1, $2, $3, $4, now() - make_interval(mins => $5))`, acme.Id, answer.Id, old.emoji, old.member, 30-i)
	}
	// More than a page of messages, each with a reaction and a pin of Ada's; the limit of pins belongs to the
	// API, not to the export.
	a.bulk(t, acme, general.Id, acme.Membership.MemberId, 600)
	a.sql(t, `insert into reactions (space_id, message_id, emoji, member_id)
		select space_id, id, '👀', author_id from messages where space_id = $1 and body like 'bulk %'`, acme.Id)
	a.sql(t, `insert into pinned_messages (space_id, conversation_id, message_id, pinned_by)
		select space_id, conversation_id, id, author_id from messages where space_id = $1 and body like 'bulk %'`, acme.Id)

	a.name(t, ada, acme, general.Id, acme.Membership.MemberId)

	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")

	if export.Format != openapi.NachoAccountExport || export.Version != openapi.AccountExportVersionN1 {
		t.Errorf("format %q version %d", export.Format, export.Version)
	}
	if export.Account.Id != ada.id || export.Account.Email != ada.email || export.Account.Avatar == nil || len(export.Account.Avatar.Data) == 0 {
		t.Errorf("account %+v", export.Account)
	}
	if export.Account.EmojiSkinTone != "light" {
		t.Errorf("skin tone in the export = %q, want light", export.Account.EmojiSkinTone)
	}
	if export.Account.ColorScheme != openapi.ColorSchemeDark {
		t.Errorf("color scheme in the export = %q, want dark", export.Account.ColorScheme)
	}
	if export.Account.ShowLocalTime {
		t.Error("the export says that others see the local time, which the account has switched off")
	}
	if export.Account.ShowSeen {
		t.Error("the export says that others see what the account has seen, which it has switched off")
	}
	if sound := export.Account.Notifications.Sound; sound == nil || *sound {
		t.Errorf("the switch for the sound is exported as %v, want false", sound)
	}
	if export.ConnectedApplications == nil || len(*export.ConnectedApplications) != 1 {
		t.Fatalf("connected applications: %+v, want ada's own", export.ConnectedApplications)
	}
	if app := (*export.ConnectedApplications)[0]; app.ClientId != assistant || app.Name != "Assistant" || app.Host == nil ||
		!slices.Equal(app.Scopes, auth.ConnectionReadScopes()) || len(app.Spaces) != 1 || app.Spaces[0].Id != acme.Id || app.LastUsedAt != nil {
		t.Errorf("connected application: %+v", app)
	}
	if len(export.Sessions) != 1 {
		t.Errorf("%d sessions, want 1", len(export.Sessions))
	}
	if len(export.Spaces) != 1 || export.Spaces[0].Slug != "acme" {
		t.Fatalf("spaces %+v, want acme alone", export.Spaces)
	}
	own := export.Spaces[0]
	if own.Membership.MemberId != acme.Membership.MemberId || own.Membership.Role != openapi.RoleOwner {
		t.Errorf("membership %+v", own.Membership)
	}
	if own.Membership.Title != "Design" || own.Membership.Phone != "555 0100" {
		t.Errorf("title and phone in the export are %q and %q", own.Membership.Title, own.Membership.Phone)
	}
	if colors := own.Membership.Colors; colors == nil || colors.Navigation != "#3b1a3e" || colors.Background != "#ffffff" {
		t.Errorf("colors of the membership in the export = %+v", colors)
	}
	if at := own.Membership.ActivityVisitedAt; at == nil || !at.Equal(seen.VisitedAt) {
		t.Errorf("the visit of the activity in the export = %v, want %v", at, seen.VisitedAt)
	}
	// The picture of her own in the space, as the server stored and serves it.
	if inAcme.AvatarUrl == nil {
		t.Fatal("the member carries no avatarUrl after setting a picture in the space")
	}
	served, _ := a.shown(t, ada, *inAcme.AvatarUrl)
	picture := own.Membership.Avatar
	if picture == nil {
		t.Fatal("the picture in the space is missing from the membership")
	}
	if string(picture.MediaType) != served.header.Get("Content-Type") || !bytes.Equal(picture.Data, served.body) {
		t.Errorf("the picture in the membership (%s) differs from the one served", picture.MediaType)
	}
	if export.Account.Avatar != nil && bytes.Equal(picture.Data, export.Account.Avatar.Data) {
		t.Error("the membership holds the avatar of the account instead of the picture in the space")
	}
	joined := []string{}
	for _, conversation := range own.Conversations {
		if named := conversation.Id == general.Id; conversation.NamedPoster == nil || *conversation.NamedPoster != named {
			t.Errorf("%v says %v about being named among those who may post, want %t", conversation.Kind, conversation.NamedPoster, named)
		}
		if conversation.Kind == openapi.Dm {
			joined = append(joined, "her own")
			continue
		}
		joined = append(joined, *conversation.Name)
	}
	if !slices.Equal(joined, []string{general.Name, "her own"}) {
		t.Errorf("conversations %v, want only %s and her own", joined, general.Name)
	}
	if got := exportedBodies(own.Messages); !slices.Equal(got, []string{"hello", "a reply", "inside"}) {
		t.Errorf("messages %v", got)
	}
	if got := len(own.Messages); got != 603 {
		t.Errorf("%d messages, want 603", got)
	}
	inTimeOrder(t, own.Messages)
	first := byBody(t, own.Messages, "hello")
	if len(first.Reactions) != 1 || first.Reactions[0].Emoji != "👍" || !slices.Equal(first.Reactions[0].MemberIds, []uuid.UUID{bobMember.Id}) {
		t.Errorf("reactions at hello %+v", first.Reactions)
	}
	reply := byBody(t, own.Messages, "a reply")
	if reply.ThreadRootId == nil || *reply.ThreadRootId != hi.Id {
		t.Errorf("the reply hangs at %v, want %s", reply.ThreadRootId, hi.Id)
	}
	if len(reply.Reactions) != 1 || reply.Reactions[0].Emoji != "❤\ufe0f" || !slices.Equal(reply.Reactions[0].MemberIds, []uuid.UUID{bobMember.Id, acme.Membership.MemberId}) {
		t.Errorf("two spellings at the reply %+v, want one emoji of Bob and Ada", reply.Reactions)
	}
	if got := len(own.Reactions); got != 602 {
		t.Errorf("%d own reactions, want 602", got)
	}
	var hearts []string
	for _, reaction := range own.Reactions {
		if reaction.MessageId == answer.Id {
			hearts = append(hearts, reaction.Emoji)
		}
	}
	if !slices.Equal(hearts, []string{"❤\ufe0f"}) {
		t.Errorf("Ada's own reactions at the reply = %q, want the one emoji as the message carries it", hearts)
	}
	if !slices.ContainsFunc(own.Reactions, func(r openapi.ExportedOwnReaction) bool { return r.MessageId == hi.Id && r.Emoji == "🎉" }) {
		t.Error("Ada's reaction at Bob's message is missing")
	}
	// Her pins, also on Bob's message and in the channel she left; not the one of the deleted message, not Bob's.
	if got := len(own.Pins); got != 603 {
		t.Errorf("%d own pins, want 603", got)
	}
	pinned := map[uuid.UUID]openapi.ExportedOwnPin{}
	for _, pin := range own.Pins {
		pinned[pin.MessageId] = pin
	}
	for _, id := range []uuid.UUID{hello.Id, hi.Id, inside.Id} {
		if _, ok := pinned[id]; !ok {
			t.Errorf("Ada's pin of %s is missing", id)
		}
	}
	if pinned[inside.Id].ConversationId != secret.Id {
		t.Errorf("the pin in the channel she left names the conversation %s", pinned[inside.Id].ConversationId)
	}
	for _, id := range []uuid.UUID{oops.Id, answer.Id} {
		if _, ok := pinned[id]; ok {
			t.Errorf("the export holds a pin of %s that is not Ada's or whose message is deleted", id)
		}
	}
	// The links she added, as they are now and also where she left; not Bob's.
	if own.Links == nil || len(*own.Links) != 2 {
		t.Fatalf("links %+v, want the two of ada", own.Links)
	}
	links := map[string]openapi.ExportedOwnLink{}
	for _, link := range *own.Links {
		links[link.Title] = link
	}
	if plan := links["The plan"]; plan.Url != "https://plan.example.com" || plan.Emoji == nil || *plan.Emoji != "📌" || plan.ConversationId != general.Id {
		t.Errorf("the changed link in the export: %+v", plan)
	}
	if left := links["Inside"]; left.ConversationId != secret.Id || left.Emoji != nil {
		t.Errorf("the link in the channel she left: %+v", left)
	}
}

// A space that is deleted holds what the account wrote there until it is removed for good: the information
// about the account names it with the moment of its deletion. The member gets into the space for nothing
// else.
func TestTheAccountExportHoldsADeletedSpaceUntilItIsRemoved(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.say(t, bob, acme, general.Id, "before the end")
	plan := a.upload(t, bob, acme, general.Id, "plan.txt", []byte("the plan"))
	a.sayWith(t, bob, acme, general.Id, "with a file", plan.Id)
	a.sql(t, "update files set status = 'released' where id = $1", plan.Id)
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}

	export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if len(export.Spaces) != 1 || export.Spaces[0].Id != acme.Id {
		t.Fatalf("spaces %+v, want the deleted acme", export.Spaces)
	}
	own := export.Spaces[0]
	if own.DeletedAt == nil {
		t.Error("the export does not say that the space is deleted")
	}
	if own.Membership.MemberId != bobMember.Id || own.Membership.Role != openapi.RoleMember {
		t.Errorf("membership %+v", own.Membership)
	}
	if got := exportedBodies(own.Messages); !slices.Equal(got, []string{"before the end", "with a file"}) {
		t.Errorf("messages %v", got)
	}
	// The file is named, but without an address: Nobody fetches anything from a deleted space.
	if files := byBody(t, own.Messages, "with a file").Files; len(files) != 1 || files[0].Id != plan.Id || files[0].ContentPath != nil {
		t.Errorf("files in a deleted space %+v, want plan.txt without an address", files)
	}
	if got := a.call(t, bob, http.MethodGet, spacePath(acme, ""), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a member reads a deleted space: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, conversationPath(acme, general.Id, "/messages"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a member reads the messages of a deleted space: status %d, body %q", got.status, got.body)
	}

	// Once it is removed for good, nothing of it is left to tell.
	a.sql(t, "delete from spaces where id = $1", acme.Id)
	if export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account"); len(export.Spaces) != 0 {
		t.Errorf("spaces %+v after the space was removed", export.Spaces)
	}
}

// The export of a space holds what its owner can read: all members with their addresses, the public
// channels and the conversations the owner belongs to, with pins, messages, reactions and files, and the
// audit log, where the export itself stands. Only owners export, also from a deleted space (docs/specification.md 4.3).
func TestTheSpaceExportHoldsWhatTheOwnerCanRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "admin")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	open := a.say(t, bob, acme, general.Id, "in the open")
	boardroom := a.channel(t, bob, acme, "boardroom", object{"private": true})
	closed := a.say(t, bob, acme, boardroom.Id, "behind closed doors")
	private := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	a.say(t, bob, acme, private.Id, "between bob and cy")
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{acme.Membership.MemberId}}), http.StatusCreated)
	a.say(t, bob, acme, direct.Id, "to ada")
	file := a.upload(t, ada, acme, general.Id, "plan.txt", []byte("the plan"))
	// The second is still being scanned: The export names it, but gives no address for its content.
	scanning := a.upload(t, ada, acme, general.Id, "draft.txt", []byte("the draft"))
	withFile := a.sayWith(t, ada, acme, general.Id, "with a file", file.Id, scanning.Id)
	a.sql(t, "update files set status = 'released' where id = $1", file.Id)
	for _, pin := range []struct {
		who          *person
		conversation uuid.UUID
		message      uuid.UUID
	}{{cy, general.Id, open.Id}, {bob, boardroom.Id, closed.Id}, {ada, general.Id, withFile.Id}} {
		if got := a.call(t, pin.who, http.MethodPut, pinPath(acme, pin.conversation, pin.message), nil); got.status != http.StatusOK {
			t.Fatalf("pin: status %d, body %q", got.status, got.body)
		}
	}
	a.addLink(t, cy, acme, general.Id, object{"title": "Plan", "url": "https://plan.example.com", "emoji": "📌"})
	a.addLink(t, ada, acme, general.Id, object{"title": "Wiki", "url": "https://wiki.example.com"})
	a.addLink(t, bob, acme, boardroom.Id, object{"title": "Minutes", "url": "https://minutes.example.com"})
	a.bulk(t, acme, general.Id, cyMember.Id, 1100)
	cyInAcme := into[openapi.Member](t, a.setPicture(t, cy, memberPath(acme, cyMember.Id)+"/avatar", pngOf(t, 40, 40)), http.StatusOK)
	// Colors of one's own say nothing about the space: its export leaves them out (docs/specification.md 3.15).
	if got := a.call(t, cy, http.MethodPatch, memberPath(acme, cyMember.Id), object{"colors": plum, "title": "Research", "phone": "555 0123"}); got.status != http.StatusOK {
		t.Fatalf("colors, title and phone: status %d, body %q", got.status, got.body)
	}
	if got := a.setPicture(t, bob, "/api/v1/account/avatar", pngOf(t, 64, 64)); got.status != http.StatusOK {
		t.Fatalf("avatar: status %d, body %q", got.status, got.body)
	}
	// Former members of accounts deleted long ago: more members than a page of the export holds.
	a.sql(t, `insert into memberships (space_id, id, role, status)
		select $1, gen_random_uuid(), 'member', 'removed' from generate_series(1, 120)`, acme.Id)

	for _, refused := range []struct {
		who    *person
		status int
		code   string
	}{{bob, http.StatusForbidden, "forbidden"}, {dan, http.StatusNotFound, "not_found"}} {
		if got := a.call(t, refused.who, http.MethodGet, spacePath(acme, "/export"), nil); !got.failed(t, refused.status, refused.code) {
			t.Errorf("export as %s: status %d, body %q", refused.who.email, got.status, got.body)
		}
	}

	a.sql(t, "update spaces set channel_retention_days = 90, direct_retention_days = 30, direct_retention_before_days = 365, direct_retention_from = now() + interval '1 day' where id = $1", acme.Id)
	a.sql(t, "update conversations set retention_own = true where id = $1", general.Id)
	// Only certain people may post in the main channel from now on, Cy among them (docs/specification.md 3.5).
	a.restrict(t, ada, acme, general.Id, true, false)
	a.name(t, ada, acme, general.Id, cyMember.Id)

	export, raw := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if strings.Contains(strings.ToLower(string(raw)), "#3b1a3e") {
		t.Error("the export of the space holds the colors of a member")
	}

	if export.Format != openapi.NachoSpaceExport || export.ExportedBy != acme.Membership.MemberId || export.Space.Slug != "acme" || export.Space.DeletedAt != nil {
		t.Errorf("format %q, by %s, space %+v", export.Format, export.ExportedBy, export.Space)
	}
	emails := map[uuid.UUID]string{}
	for _, member := range export.Members {
		if want := map[bool]string{true: "Research 555 0123", false: " "}[member.Id == cyMember.Id]; member.Title+" "+member.Phone != want {
			t.Errorf("member %s says %q of themselves in the export, want %q", member.Name, member.Title+" "+member.Phone, want)
		}
		if member.Email != nil {
			emails[member.Id] = *member.Email
		}
	}
	if emails[bobMember.Id] != bob.email || emails[cyMember.Id] != cy.email || len(export.Members) != 123 {
		t.Errorf("%d members, with the addresses %v", len(export.Members), emails)
	}
	// A picture of one's own in the space belongs to the space; the avatar of an account does not.
	if cyInAcme.AvatarUrl == nil {
		t.Fatal("the member carries no avatarUrl after setting a picture in the space")
	}
	served, _ := a.shown(t, ada, *cyInAcme.AvatarUrl)
	for _, member := range export.Members {
		switch {
		case member.Id == cyMember.Id:
			if member.Avatar == nil || string(member.Avatar.MediaType) != served.header.Get("Content-Type") || !bytes.Equal(member.Avatar.Data, served.body) {
				t.Errorf("the picture of cy in the space is missing or differs from the one served: %v", member.Avatar != nil)
			}
		case member.Avatar != nil:
			t.Errorf("member %s has a picture in the export, but none of their own in the space", member.Id)
		}
	}
	kinds := map[uuid.UUID]openapi.ExportedConversation{}
	for _, conversation := range export.Conversations {
		kinds[conversation.Id] = conversation
	}
	if _, ok := kinds[general.Id]; !ok || len(kinds) != 3 {
		t.Errorf("conversations %+v, want the main channel, the direct conversation with Ada and Ada's own", export.Conversations)
	}
	if got := kinds[general.Id]; !*got.PostingRestricted || *got.RepliesRestricted || !slices.Equal(*got.NamedPosterIds, []uuid.UUID{cyMember.Id}) {
		t.Errorf("who may post in the main channel: %t, %t, %v", *got.PostingRestricted, *got.RepliesRestricted, *got.NamedPosterIds)
	}
	if got := kinds[direct.Id]; *got.PostingRestricted || *got.RepliesRestricted || len(*got.NamedPosterIds) != 0 {
		t.Errorf("who may post in the direct conversation: %t, %t, %v", *got.PostingRestricted, *got.RepliesRestricted, *got.NamedPosterIds)
	}
	// How long messages are kept, of the space and of a channel with a period of its own.
	if got := export.Space.Retention; got.Channels.Days == nil || *got.Channels.Days != 90 || *got.DirectMessages.Days != 365 || *got.DirectMessages.Next.Days != 30 {
		t.Errorf("the periods of the space are %+v", got)
	}
	if got := kinds[general.Id].Retention; got == nil || !got.Own || got.Days != nil || kinds[direct.Id].Retention != nil {
		t.Errorf("the period of the channel is %+v, of the direct conversation %+v", got, kinds[direct.Id].Retention)
	}
	if got := kinds[direct.Id].MemberIds; len(got) != 2 || !slices.Contains(got, bobMember.Id) {
		t.Errorf("members of the direct conversation %v", got)
	}
	// The pins of what the file holds, the newest first; the private channel's stay out with it.
	pins := kinds[general.Id].Pins
	if len(pins) != 2 || pins[0].MessageId != withFile.Id || pins[0].PinnedBy != acme.Membership.MemberId ||
		pins[1].MessageId != open.Id || pins[1].PinnedBy != cyMember.Id || pins[1].PinnedAt.After(pins[0].PinnedAt) {
		t.Errorf("pins of the main channel %+v", pins)
	}
	if got := kinds[direct.Id].Pins; got == nil || len(got) != 0 {
		t.Errorf("pins of the direct conversation %+v, want none", got)
	}
	// Its links, in their order.
	links := kinds[general.Id].Links
	if links == nil || len(*links) != 2 || (*links)[0].Title != "Plan" || (*links)[0].Url != "https://plan.example.com" || (*links)[0].Emoji == nil ||
		(*links)[0].AddedBy != cyMember.Id || (*links)[1].Title != "Wiki" || (*links)[1].Emoji != nil || (*links)[1].AddedBy != acme.Membership.MemberId {
		t.Errorf("links of the main channel %+v", links)
	}
	if got := kinds[direct.Id].Links; got == nil || len(*got) != 0 {
		t.Errorf("links of the direct conversation %+v, want none", got)
	}
	if strings.Contains(string(raw), "minutes.example.com") {
		t.Error("the export holds a link of a private channel the owner is not in")
	}
	if got := exportedBodies(export.Messages); !slices.Equal(got, []string{"in the open", "to ada", "with a file"}) {
		t.Errorf("messages %v", got)
	}
	if got := len(export.Messages); got != 1103 {
		t.Errorf("%d messages, want 1103", got)
	}
	inTimeOrder(t, export.Messages)
	attached := map[string]openapi.ExportedFile{}
	for _, f := range byBody(t, export.Messages, "with a file").Files {
		attached[f.Name] = f
	}
	plan, draft := attached["plan.txt"], attached["draft.txt"]
	if len(attached) != 2 || plan.ContentPath == nil || *plan.ContentPath != filePath(acme, file.Id, "/content") {
		t.Errorf("files %+v", attached)
	}
	if draft.Id != scanning.Id || draft.Status != openapi.Scanning || draft.ContentPath != nil {
		t.Errorf("a file under scan in the export: %+v, want it without an address for its content", draft)
	}
	if got := a.audits(t, acme, "space.exported"); got != 1 {
		t.Errorf("%d exports in the audit log, want 1", got)
	}
	if !slices.ContainsFunc(export.AuditEvents, func(e openapi.ExportedAuditEvent) bool { return e.Action == "space.exported" }) {
		t.Error("the export is not in its own audit log")
	}

	// A deleted space can still be taken along while it can be restored.
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	again := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if again.Space.DeletedAt == nil {
		t.Error("the export of the deleted space does not say it is deleted")
	}
	files := byBody(t, again.Messages, "with a file").Files
	if len(files) != 2 {
		t.Errorf("files in the export of the deleted space %+v, want plan.txt and draft.txt", files)
	}
	for _, f := range files {
		if f.ContentPath != nil {
			t.Errorf("%s in the export of a deleted space has the address %s, which nobody can fetch", f.Name, *f.ContentPath)
		}
	}
}

// An owner who loses the role while the export runs gets no further page: each page asks again whether the
// account may export, and the file stays incomplete.
func TestAnExportEndsWhenTheOwnerLosesTheRole(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "owner")
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	service := spaces.NewService(tenants, jobs, a.box, a.public, chat.NewService(tenants, jobs, a.public, a.store), a.installation)
	export, err := service.ExportSpace(t.Context(), ada.id, acme.Id)
	if err != nil {
		t.Fatal(err)
	}
	// The first part has been read and checked; then Bob takes Ada's role.
	if got := a.call(t, bob, http.MethodPatch, spacePath(acme, "/members/"+acme.Membership.MemberId.String()), object{"role": "member"}); got.status != http.StatusOK {
		t.Fatalf("demote Ada: status %d, body %q", got.status, got.body)
	}
	var out bytes.Buffer
	err = export.WriteTo(t.Context(), jsonstream.New(&out))
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || refusal.Code != apierror.CodeForbidden {
		t.Errorf("writing after the role is gone: %v, want forbidden", err)
	}
	if json.Valid(out.Bytes()) {
		t.Errorf("the export ended as a complete file: %s", out.String())
	}
}
