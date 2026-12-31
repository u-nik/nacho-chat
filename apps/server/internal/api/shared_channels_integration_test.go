//go:build integration

package api_test

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// sharing is two spaces that share a channel (docs/specification.md 3.27): acme shared "launch", globex accepted it
// as "acme-launch". ada and mia are of acme, bob and tim of globex.
type sharing struct {
	acme, globex    openapi.Space
	ada, mia        *person
	bob, tim        *person
	adaMember       uuid.UUID
	miaMember       uuid.UUID
	bobMember       uuid.UUID
	timMember       uuid.UUID
	launch, copy    openapi.Conversation
	invitationToken string
}

// channelInvitation invites another space into a channel and returns the invitation with the token of its link.
func (a *app) channelInvitation(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) (openapi.ChannelInvitation, string) {
	t.Helper()
	answered := a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/channel-invitations"), nil)
	created := into[openapi.ChannelInvitation](t, answered, http.StatusCreated)
	if location := answered.header.Get("Location"); location != spacePath(space, "/channel-invitations/", created.Id.String()) {
		t.Errorf("the invitation is at %q", location)
	}
	if created.Url == nil || !strings.HasPrefix(*created.Url, a.origin+"/channel-invitations/") {
		t.Fatalf("channel invitation carries the address %v", created.Url)
	}
	return created, strings.TrimPrefix(*created.Url, a.origin+"/channel-invitations/")
}

// sharing returns the two spaces once acme's channel is linked to globex's copy.
func (a *app) sharing(t *testing.T) sharing {
	t.Helper()
	s := a.acceptedSharing(t)
	a.startWorker(t)
	a.linked(t, s)
	return s
}

// acceptedSharing returns the two spaces as globex accepted the invitation: no job has run yet, the worker is not
// started.
func (a *app) acceptedSharing(t *testing.T) sharing {
	t.Helper()
	s := sharing{ada: a.person(t, "ada"), mia: a.person(t, "mia"), bob: a.person(t, "bob"), tim: a.person(t, "tim")}
	s.acme = a.space(t, s.ada, "acme")
	s.globex = a.space(t, s.bob, "globex")
	s.miaMember = a.join(t, s.ada, s.acme, s.mia, "member").Id
	s.timMember = a.join(t, s.bob, s.globex, s.tim, "member").Id
	s.adaMember = memberOf(t, a.members(t, s.ada, s.acme), "Ada").Id
	s.bobMember = memberOf(t, a.members(t, s.bob, s.globex), "Bob").Id
	s.launch = a.channel(t, s.ada, s.acme, "launch", nil)
	a.addTo(t, s.ada, s.acme, s.launch.Id, s.miaMember)
	_, s.invitationToken = a.channelInvitation(t, s.ada, s.acme, s.launch.Id)
	preview := into[openapi.ChannelInvitationPreview](t, a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+s.invitationToken, nil), http.StatusOK)
	if preview.SpaceName != "Acme" || preview.ChannelName != "launch" {
		t.Fatalf("the preview shows %+v", preview)
	}
	acceptance := a.call(t, s.bob, http.MethodPost, spacePath(s.globex, "/shared-channels"),
		object{"token": s.invitationToken, "name": "acme-launch", "memberIds": []uuid.UUID{s.timMember}})
	accepted := into[openapi.SharedChannelCreated](t, acceptance, http.StatusCreated)
	if location := acceptance.header.Get("Location"); location != spacePath(s.globex, "/shared-channels/", accepted.Conversation.Id.String()) {
		t.Errorf("the shared channel is at %q", location)
	}
	if len(accepted.SkippedMemberIds) != 0 || accepted.SharedChannel.Origin || accepted.SharedChannel.SpaceName != "Acme" {
		t.Fatalf("the acceptance answers %+v", accepted)
	}
	s.copy = accepted.Conversation
	if s.copy.Kind != openapi.Private || s.copy.Shared == nil || s.copy.Shared.Origin {
		t.Fatalf("the copy is %+v", s.copy)
	}
	return s
}

func (a *app) linked(t *testing.T, s sharing) {
	t.Helper()
	eventually(t, "the channel of acme is linked", func() bool {
		shared := a.conversation(t, s.ada, s.acme, s.launch.Id).Shared
		return shared != nil && shared.Origin && shared.SpaceName == "Globex"
	})
}

func memberOf(t *testing.T, members []openapi.Member, name string) openapi.Member {
	t.Helper()
	for _, member := range members {
		if member.Name == name {
			return member
		}
	}
	t.Fatalf("no member is called %s", name)
	return openapi.Member{}
}

// saying is the message that says text.
func saying(text string) func(openapi.Message) bool {
	return func(message openapi.Message) bool { return message.Body == text }
}

// channelMembers returns the members of a conversation as who sees them.
func (a *app) channelMembers(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID) []openapi.ConversationMember {
	t.Helper()
	return into[openapi.ConversationMemberList](t, a.call(t, who, http.MethodGet, conversationPath(space, conversation, "/members"), nil), http.StatusOK).Items
}

// standIn returns the external member that stands for somebody of the other space in a conversation, by name.
func (a *app) standIn(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, name string) (openapi.MemberRef, bool) {
	t.Helper()
	for _, member := range a.channelMembers(t, who, space, conversation) {
		if member.Member.Name == name && member.Member.Kind == openapi.MemberKindExternal {
			return member.Member, true
		}
	}
	return openapi.MemberRef{}, false
}

// copied waits for a message of the history to be what want says: a copy has an ID of its own, so a test finds it
// by its text first.
func (a *app) copied(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, what string, want func(openapi.Message) bool) openapi.Message {
	t.Helper()
	var found openapi.Message
	eventually(t, what, func() bool {
		for _, item := range a.history(t, who, space, conversation, "") {
			if want(item) {
				found = item
				return true
			}
		}
		return false
	})
	return found
}

// Two spaces share a channel: each keeps its own, people of the other space are external members of it, and what
// is said, answered, reacted, edited and deleted in either arrives in the other, with mentions that mean the same.
func TestTwoSpacesShareAChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)

	var timThere, adaHere openapi.MemberRef
	eventually(t, "the people of each space in the other's channel", func() bool {
		var ok1, ok2, ok3, ok4 bool
		timThere, ok1 = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		_, ok2 = a.standIn(t, s.ada, s.acme, s.launch.Id, "Bob")
		adaHere, ok3 = a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		_, ok4 = a.standIn(t, s.tim, s.globex, s.copy.Id, "Mia")
		return ok1 && ok2 && ok3 && ok4
	})
	if timThere.ExternalSpace == nil || *timThere.ExternalSpace != "Globex" || adaHere.ExternalSpace == nil || *adaHere.ExternalSpace != "Acme" {
		t.Fatalf("the external members name the spaces %v and %v", timThere.ExternalSpace, adaHere.ExternalSpace)
	}
	// Each channel counts the other space's people among its members.
	if got := a.conversation(t, s.ada, s.acme, s.launch.Id).MemberCount; got != 4 {
		t.Errorf("acme's channel counts %d members, want 4", got)
	}
	if got := a.conversation(t, s.tim, s.globex, s.copy.Id).MemberCount; got != 4 {
		t.Errorf("globex's channel counts %d members, want 4", got)
	}
	// Members see each other's addresses, but nobody sees one across spaces (3.3): a stand-in has none, neither in
	// its profile nor in the list.
	if tim := a.member(t, s.mia, s.acme, timThere.Id); tim.Email != nil {
		t.Errorf("mia sees tim's stand-in with the address %q", *tim.Email)
	}
	for _, member := range a.members(t, s.mia, s.acme) {
		if member.Kind == openapi.MemberKindExternal && member.Email != nil {
			t.Errorf("the list shows %s of globex with the address %q", member.Name, *member.Email)
		}
	}
	// A stand-in is no bot of this space: the list without the bots keeps it, the list of the bots does not have it.
	others := into[openapi.MemberList](t, a.call(t, s.mia, http.MethodGet, spacePath(s.acme, "/members?bots=false"), nil), http.StatusOK).Items
	if got := names(others); !slices.Equal(got, []string{"Ada", "Bob", "Mia", "Tim"}) {
		t.Errorf("acme's members without its bots are %v, want its people and those of globex", got)
	}
	if bots := into[openapi.MemberList](t, a.call(t, s.mia, http.MethodGet, spacePath(s.acme, "/members?bots=true"), nil), http.StatusOK).Items; len(bots) != 0 {
		t.Errorf("acme's bots are %v, want none", names(bots))
	}

	// A message with a mention of the other space's person, as acme knows them.
	said := a.say(t, s.ada, s.acme, s.launch.Id, "hello <@"+timThere.Id.String()+"> and <#"+s.launch.Id.String()+">")
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("hello <@"+s.timMember.String()+"> and <#"+s.copy.Id.String()+">"))
	if copy.Id == said.Id {
		t.Error("the copy has the ID of its original")
	}
	if copy.Author.Id != adaHere.Id || copy.Author.Kind != openapi.MemberKindExternal {
		t.Errorf("the copy is by %+v, want Ada's stand-in", copy.Author)
	}
	if want := "hello <@" + s.timMember.String() + "> and <#" + s.copy.Id.String() + ">"; copy.Body != want {
		t.Errorf("the copy says %q, want %q", copy.Body, want)
	}
	if len(copy.Mentions) != 1 || copy.Mentions[0].Id != s.timMember {
		t.Errorf("the copy mentions %+v, want Tim of globex", copy.Mentions)
	}

	// An answer and a reaction of globex arrive in acme.
	a.reply(t, s.tim, s.globex, s.copy.Id, copy.Id, "on it")
	eventually(t, "the answer in acme", func() bool {
		replies := a.replies(t, s.ada, s.acme, s.launch.Id, said.Id, "")
		return len(replies) == 1 && replies[0].Author.Id == timThere.Id && replies[0].Body == "on it"
	})
	if got := a.call(t, s.tim, http.MethodPut, messagePath(s.globex, s.copy.Id, copy.Id)+"/reactions/%F0%9F%91%8D", nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "the reaction in acme", func(message openapi.Message) bool {
		return message.Id == said.Id && len(message.Reactions) == 1 && message.Reactions[0].Emoji == "👍" && message.Reactions[0].Count == 1
	})

	// An edit and a deletion of the author's space follow.
	if got := a.call(t, s.ada, http.MethodPatch, messagePath(s.acme, s.launch.Id, said.Id), object{"body": "hello everybody"}); got.status != http.StatusOK {
		t.Fatalf("edit: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, "the edit in globex", func(message openapi.Message) bool {
		return message.Id == copy.Id && message.Body == "hello everybody" && message.EditedAt != nil && len(message.Reactions) == 1
	})
	gone := a.say(t, s.ada, s.acme, s.launch.Id, "a mistake")
	goneCopy := a.copied(t, s.tim, s.globex, s.copy.Id, "the second message in globex", saying("a mistake"))
	if got := a.call(t, s.ada, http.MethodDelete, messagePath(s.acme, s.launch.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, "the deletion in globex", func(message openapi.Message) bool {
		return message.Id == goneCopy.Id && message.DeletedAt != nil
	})

	// Nobody of globex changes acme's message, and acme's people are nobody to put anywhere in globex.
	if got := a.call(t, s.bob, http.MethodPatch, messagePath(s.globex, s.copy.Id, copy.Id), object{"body": "taken over"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob edits the copy of ada's message: status %d, body %q", got.status, got.body)
	}
	general := a.mainChannel(t, s.bob, s.globex)
	if got := a.call(t, s.bob, http.MethodPut, conversationPath(s.globex, general.Id, "/members/", adaHere.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob puts ada's stand-in into a channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", adaHere.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob takes ada's stand-in out of the copy: status %d, body %q", got.status, got.body)
	}
	keeper := a.newRole(t, s.bob, s.globex, "Keeper")
	if got := a.call(t, s.bob, http.MethodPatch, memberPath(s.globex, adaHere.Id), object{"roleId": keeper.Id}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("give an external member a role: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodPatch, memberPath(s.globex, adaHere.Id), object{"status": "deactivated"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob deactivates ada's stand-in: status %d, body %q", got.status, got.body)
	}

	// Each space finds the message in its own search.
	found := into[openapi.SearchResultList](t, a.call(t, s.tim, http.MethodGet, spacePath(s.globex, "/messages?query=everybody"), nil), http.StatusOK)
	if len(found.Items) != 1 || found.Items[0].Message.Id != copy.Id {
		t.Errorf("tim finds %v in globex", found.Items)
	}

	// Ending the connection: each space keeps what was said; the people of the other space leave the channel.
	if got := a.call(t, s.bob, http.MethodDelete, spacePath(s.globex, "/shared-channels/", s.copy.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("end: status %d, body %q", got.status, got.body)
	}
	if a.conversation(t, s.tim, s.globex, s.copy.Id).Shared != nil {
		t.Error("the copy is still shared after globex ended it")
	}
	eventually(t, "acme's side of the connection ends", func() bool {
		return a.conversation(t, s.ada, s.acme, s.launch.Id).Shared == nil
	})
	if _, still := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim"); still {
		t.Error("tim is still in acme's channel")
	}
	if replies := a.replies(t, s.ada, s.acme, s.launch.Id, said.Id, ""); len(replies) != 1 || replies[0].Author.Id != timThere.Id {
		t.Errorf("acme lost tim's answer: %v", replies)
	}
	a.say(t, s.ada, s.acme, s.launch.Id, "anybody there?")
	if slices.ContainsFunc(a.history(t, s.tim, s.globex, s.copy.Id, ""), saying("anybody there?")) {
		t.Error("a message after the end reached globex")
	}
	if got := a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+s.invitationToken, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("the used invitation: status %d, body %q", got.status, got.body)
	}
}

// A file sent in a shared channel reaches the other space as a file of its own, once it is released there.
func TestTheFilesOfASharedChannelAreCopied(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	content := []byte("the plan for the launch")
	file := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", content)
	a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", file.Id)
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the file in globex", func(message openapi.Message) bool {
		return message.Body == "the plan" && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	})
	copied := copy.Attachments[0]
	if copied.Name != "plan.txt" || copied.Size != int64(len(content)) {
		t.Fatalf("the copy carries %+v", copied)
	}
	if _, got := a.download(t, s.tim, filePath(s.globex, copied.Id, "/content")); string(got) != string(content) {
		t.Errorf("tim downloads %q from globex", got)
	}
	if a.count(t, "select count(*) from files where id = $1 and space_id = $2 and object_key like 'spaces/' || $2::text || '/%'", copied.Id, s.globex.Id) != 1 {
		t.Error("the copy of the file is no object of globex")
	}
}

// Nothing of a shared channel reaches a third space, and nothing of either space reaches the other except through
// the channel: the other space's routes answer as for a space that does not exist.
func TestASharedChannelIsClosedToEverybodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eve := a.person(t, "eve")
	initech := a.space(t, eve, "initech")

	for _, path := range []string{
		spacePath(s.acme, "/shared-channels"),
		spacePath(s.acme, "/shared-channels/", s.launch.Id.String()),
		conversationPath(s.acme, s.launch.Id),
		conversationPath(s.acme, s.launch.Id, "/messages"),
		spacePath(s.acme, "/members"),
	} {
		for name, who := range map[string]*person{"eve of initech": eve, "tim of globex": s.tim, "bob of globex": s.bob} {
			if got := a.call(t, who, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s reads %s: status %d, body %q", name, path, got.status, got.body)
			}
		}
	}
	// Initech's own routes name neither of the two.
	if got := a.call(t, eve, http.MethodGet, spacePath(initech, "/shared-channels/", s.launch.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("initech finds acme's channel: status %d, body %q", got.status, got.body)
	}
	listed := into[openapi.SharedChannelList](t, a.call(t, eve, http.MethodGet, spacePath(initech, "/shared-channels"), nil), http.StatusOK)
	if len(listed.Items) != 0 {
		t.Errorf("initech shares %v", listed.Items)
	}
	// The member list shows the other space's people only to who sees a channel they are in: acme's channel is public,
	// globex's copy private.
	carl, gina := a.person(t, "carl"), a.person(t, "gina")
	a.join(t, s.ada, s.acme, carl, "member")
	a.join(t, s.bob, s.globex, gina, "member")
	eventually(t, "the people of each space in the other's channel", func() bool {
		_, ok1 := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		_, ok2 := a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok1 && ok2
	})
	if !slices.ContainsFunc(a.members(t, carl, s.acme), func(member openapi.Member) bool { return member.Name == "Tim" }) {
		t.Error("carl does not find tim of the public shared channel among the members")
	}
	for _, member := range a.members(t, gina, s.globex) {
		if member.Kind == openapi.MemberKindExternal {
			t.Errorf("gina, outside the private copy, lists %s", member.Name)
		}
	}
	if !slices.ContainsFunc(a.members(t, s.tim, s.globex), func(member openapi.Member) bool { return member.Name == "Ada" }) {
		t.Error("tim, in the copy, does not find ada among the members")
	}
	// Nor do the details or the picture of a stand-in reach anybody outside the copy, and no group takes one in.
	adaHere, _ := a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
	if got := a.call(t, gina, http.MethodGet, memberPath(s.globex, adaHere.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("gina reads ada's stand-in: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.tim, http.MethodGet, memberPath(s.globex, adaHere.Id), nil); got.status != http.StatusOK {
		t.Errorf("tim reads ada's stand-in: status %d, body %q", got.status, got.body)
	}
	crew := a.group(t, s.bob, s.globex, "crew", nil)
	if got := a.call(t, s.bob, http.MethodPut, groupPath(s.globex, crew.Id, "/members/", adaHere.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a stand-in joins a group: status %d, body %q", got.status, got.body)
	}
}

// What a shared channel refuses: the main channel is not shared, a channel is shared once, a shared one is not
// archived, a member does not share, and the copy takes nobody who is a member of the other space as well.
func TestWhatASharedChannelRefuses(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)

	main := a.mainChannel(t, s.ada, s.acme)
	if got := a.call(t, s.ada, http.MethodPost, conversationPath(s.acme, main.Id, "/channel-invitations"), nil); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("sharing the main channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.ada, http.MethodPost, conversationPath(s.acme, s.launch.Id, "/channel-invitations"), nil); !got.failed(t, http.StatusConflict, "channel_shared") {
		t.Errorf("sharing a shared channel again: status %d, body %q", got.status, got.body)
	}
	launch := a.conversation(t, s.ada, s.acme, s.launch.Id)
	if got := a.call(t, s.ada, http.MethodPatch, conversationPath(s.acme, s.launch.Id), object{"archived": true}, ifMatch(launch.Etag)); !got.failed(t, http.StatusConflict, "channel_shared") {
		t.Errorf("archiving a shared channel: status %d, body %q", got.status, got.body)
	}
	other := a.channel(t, s.mia, s.acme, "mias", nil)
	if got := a.call(t, s.mia, http.MethodPost, conversationPath(s.acme, other.Id, "/channel-invitations"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member shares a channel: status %d, body %q", got.status, got.body)
	}

	// Somebody in both spaces takes part through acme, where the channel began.
	both := a.person(t, "both")
	a.join(t, s.ada, s.acme, both, "member")
	bothInGlobex := a.join(t, s.bob, s.globex, both, "member").Id
	if got := a.call(t, s.bob, http.MethodPut, conversationPath(s.globex, s.copy.Id, "/members/", bothInGlobex.String()), nil); !got.failed(t, http.StatusConflict, "member_of_other_space") {
		t.Errorf("adding somebody of both spaces to the copy: status %d, body %q", got.status, got.body)
	}
	// Accepting for globex with nobody but oneself, who takes part through acme, creates nothing: the copy would be
	// seen by nobody in globex. The invitation stays open.
	a.call(t, s.bob, http.MethodPatch, memberPath(s.globex, bothInGlobex), object{"role": "admin"})
	_, token := a.channelInvitation(t, s.ada, s.acme, other.Id)
	if got := a.call(t, both, http.MethodPost, spacePath(s.globex, "/shared-channels"), object{"token": token, "name": "mias", "memberIds": []uuid.UUID{}}); !got.failed(t, http.StatusConflict, "member_of_other_space") {
		t.Errorf("accepting for nobody: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+token, nil); got.status != http.StatusOK {
		t.Errorf("the invitation after the refusal: status %d, body %q", got.status, got.body)
	}

	// Only owners and admins put people into the copy.
	if got := a.call(t, s.tim, http.MethodPut, conversationPath(s.globex, s.copy.Id, "/members/", s.bobMember.String()), nil); got.status != http.StatusOK {
		t.Fatalf("bob is in the copy already: status %d, body %q", got.status, got.body)
	}
	newcomer := a.person(t, "newcomer")
	newcomerMember := a.join(t, s.bob, s.globex, newcomer, "member").Id
	if got := a.call(t, s.tim, http.MethodPut, conversationPath(s.globex, s.copy.Id, "/members/", newcomerMember.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member of the copy adds somebody: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodPut, conversationPath(s.globex, s.copy.Id, "/members/", newcomerMember.String()), nil); got.status != http.StatusCreated {
		t.Errorf("the owner adds somebody to the copy: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the newcomer in acme's channel", func() bool {
		_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Newcomer")
		return ok
	})
}

// Whoever shares a channel with somebody of the other space writes to them directly: each space keeps the direct
// message, and what is said there reaches the other.
func TestPeopleOfASharedChannelWriteToEachOtherDirectly(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var adaHere openapi.MemberRef
	eventually(t, "ada in globex's copy", func() bool {
		var ok bool
		adaHere, ok = a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok
	})
	direct := into[openapi.Conversation](t, a.call(t, s.tim, http.MethodPost, spacePath(s.globex, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{adaHere.Id}}), http.StatusCreated)
	if direct.Shared == nil || !direct.Shared.Origin {
		t.Fatalf("the direct message is %+v", direct)
	}
	a.say(t, s.tim, s.globex, direct.Id, "a word in private")
	var copy openapi.Conversation
	eventually(t, "the direct message in acme", func() bool {
		for _, conversation := range a.conversations(t, s.ada, s.acme) {
			if conversation.Kind == openapi.Dm && conversation.Shared != nil {
				copy = conversation
				return true
			}
		}
		return false
	})
	a.copied(t, s.ada, s.acme, copy.Id, "the message in acme's direct message", saying("a word in private"))
	a.say(t, s.ada, s.acme, copy.Id, "back to you")
	a.copied(t, s.tim, s.globex, direct.Id, "the answer in globex", saying("back to you"))
	// What somebody of the other space has seen is not copied, so nobody learns of it on either side (3.13).
	for _, side := range []struct {
		who          *person
		space        openapi.Space
		conversation uuid.UUID
	}{{s.ada, s.acme, copy.Id}, {s.tim, s.globex, direct.Id}} {
		a.seen(t, side.who, side.space, side.conversation, 2)
		if got := a.conversation(t, side.who, side.space, side.conversation); got.Membership == nil || got.Membership.Seen != nil {
			t.Errorf("%s learns in a shared direct message: %+v", side.who.name, got.Membership)
		}
	}
	if n := a.count(t, "select count(*) from conversation_members where seen_seq > 0"); n != 0 {
		t.Errorf("stored in %d places what was seen in a shared direct message", n)
	}

	// Mia shares the channel as well, but a group with the other space is not a direct message the two can have.
	miaHere, _ := a.standIn(t, s.tim, s.globex, s.copy.Id, "Mia")
	if got := a.call(t, s.tim, http.MethodPost, spacePath(s.globex, "/direct-conversations"), object{"memberIds": []uuid.UUID{adaHere.Id, miaHere.Id}}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a group direct message with the other space: status %d, body %q", got.status, got.body)
	}
}

// Somebody who took part from the other space and then joins the space that shared the channel becomes their stand-in
// there: what they wrote keeps its author, and they take part through that space alone.
func TestAStandInBecomesTheMemberOfWhoJoins(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	a.say(t, s.tim, s.globex, s.copy.Id, "greetings from globex")
	copied := a.copied(t, s.ada, s.acme, s.launch.Id, "tim's message in acme", saying("greetings from globex"))

	joined := a.join(t, s.ada, s.acme, s.tim, "member")
	if joined.Id != timThere.Id || joined.Kind != openapi.MemberKindPerson || joined.ExternalSpace != nil {
		t.Fatalf("tim joins acme as %+v, want the member of his stand-in %s", joined, timThere.Id)
	}
	for _, message := range a.history(t, s.tim, s.acme, s.launch.Id, "") {
		if message.Id == copied.Id && (message.Author.Id != joined.Id || message.Author.Kind != openapi.MemberKindPerson) {
			t.Errorf("tim's message in acme is by %+v", message.Author)
		}
	}
	// He takes part through acme, where the channel began: globex's copy lets him go.
	eventually(t, "tim leaves globex's copy", func() bool {
		return !slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	})
	a.say(t, s.bob, s.globex, s.copy.Id, "welcome to acme, tim")
	a.copied(t, s.tim, s.acme, s.launch.Id, "bob's message for tim in acme", saying("welcome to acme, tim"))
}

// The same where the domain of the address lets the person in: no second member stands beside the stand-in.
func TestAStandInBecomesTheMemberOfWhoJoinsThroughADomain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	a.provenDomain(t, s.ada, s.acme, "example.com")
	if offers := a.joinable(t, s.tim); len(offers) != 1 || offers[0].Id != s.acme.Id {
		t.Fatalf("tim, who is there as an external member, is offered %+v", offers)
	}
	joined := into[openapi.InvitationAcceptance](t, a.call(t, s.tim, http.MethodPost, spacePath(s.acme, "/join"), nil), http.StatusCreated).Member
	if joined.Id != timThere.Id || joined.Kind != openapi.MemberKindPerson || joined.ExternalSpace != nil || joined.Role != openapi.RoleMember {
		t.Fatalf("tim joins acme as %+v, want the member of his stand-in %s", joined, timThere.Id)
	}
	eventually(t, "tim leaves globex's copy", func() bool {
		return !slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	})
}

// A person who deletes their account is forgotten on the other side as well: their stand-in keeps what they wrote, as
// "Deleted user", without name, picture or the ID of their account.
func TestTheStandInOfADeletedAccountIsForgotten(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	a.say(t, s.tim, s.globex, s.copy.Id, "before I go")
	copied := a.copied(t, s.ada, s.acme, s.launch.Id, "tim's message in acme", saying("before I go"))

	a.holdDeletions(t)
	if deleted := a.deleteAccount(t, s.tim, s.tim.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, s.tim); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	eventually(t, "acme forgets tim's stand-in", func() bool {
		member := a.member(t, s.ada, s.acme, timThere.Id)
		return member.Name == "" && member.Status == openapi.MemberStatusRemoved && member.AvatarUrl == nil
	})
	if n := a.count(t, "select count(*) from external_members where member_id = $1 and peer_account_id is not null", timThere.Id); n != 0 {
		t.Error("acme still holds the ID of tim's account")
	}
	for _, message := range a.history(t, s.ada, s.acme, s.launch.Id, "") {
		if message.Id == copied.Id && (message.Author.Id != timThere.Id || message.Author.Name != "") {
			t.Errorf("tim's message in acme is by %+v", message.Author)
		}
	}
}

// A channel shared anew with the same space gets a new copy there, and a reply to a message from the first connection
// arrives in it with that message.
func TestAChannelSharedAgainGetsANewCopy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	root := a.say(t, s.ada, s.acme, s.launch.Id, "from the first time")
	first := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in the first copy", saying("from the first time"))
	// Tim reacts on the first copy, so the original notes a revision of that copy.
	for _, emoji := range []string{"%F0%9F%91%8D", "%F0%9F%91%80"} {
		if got := a.call(t, s.tim, http.MethodPut, messagePath(s.globex, s.copy.Id, first.Id)+"/reactions/"+emoji, nil); got.status >= 300 {
			t.Fatalf("react: status %d, body %q", got.status, got.body)
		}
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "tim's reactions in acme", func(message openapi.Message) bool {
		return message.Id == root.Id && len(message.Reactions) == 2
	})
	if got := a.call(t, s.ada, http.MethodDelete, spacePath(s.acme, "/shared-channels/", s.launch.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("end: status %d, body %q", got.status, got.body)
	}
	eventually(t, "globex's side ends", func() bool { return a.conversation(t, s.tim, s.globex, s.copy.Id).Shared == nil })

	_, token := a.channelInvitation(t, s.ada, s.acme, s.launch.Id)
	second := into[openapi.SharedChannelCreated](t, a.call(t, s.bob, http.MethodPost, spacePath(s.globex, "/shared-channels"),
		object{"token": token, "name": "acme-launch-again", "memberIds": []uuid.UUID{s.timMember}}), http.StatusCreated).Conversation
	eventually(t, "acme's side is linked again", func() bool {
		shared := a.conversation(t, s.ada, s.acme, s.launch.Id).Shared
		return shared != nil && shared.SpaceName == "Globex"
	})
	a.reply(t, s.ada, s.acme, s.launch.Id, root.Id, "and once more")
	copied := a.copied(t, s.tim, s.globex, second.Id, "the root in the new copy", saying("from the first time"))
	eventually(t, "the reply in the new copy", func() bool {
		replies := a.replies(t, s.tim, s.globex, second.Id, copied.Id, "")
		return len(replies) == 1 && replies[0].Body == "and once more"
	})
	if replies := a.replies(t, s.tim, s.globex, s.copy.Id, first.Id, ""); len(replies) != 0 {
		t.Errorf("the reply reached the first copy: %v", replies)
	}
	// A reaction on the new copy reaches the original, although the new copy counts its revisions from the start.
	if got := a.call(t, s.tim, http.MethodPut, messagePath(s.globex, second.Id, copied.Id)+"/reactions/%F0%9F%8E%89", nil); got.status >= 300 {
		t.Fatalf("react on the new copy: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "the reaction on the new copy in acme", func(message openapi.Message) bool {
		return message.Id == root.Id && slices.ContainsFunc(message.Reactions, func(reaction openapi.Reaction) bool { return reaction.Emoji == "🎉" })
	})
}

// A copy that its own people have all left goes, like every private channel nobody is in, and ends the connection.
func TestACopyLeftByItsPeopleGoes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eventually(t, "acme's people in the copy", func() bool {
		_, ok := a.standIn(t, s.tim, s.globex, s.copy.Id, "Ada")
		return ok
	})
	if got := a.call(t, s.tim, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.timMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	// Bob is the last of globex in it, among the stand-ins of acme: the warnings say so.
	if shared := a.conversation(t, s.bob, s.globex, s.copy.Id).Shared; shared == nil || shared.OwnMembers == nil || *shared.OwnMembers != 1 {
		t.Errorf("the copy shares %+v, want one member of globex", shared)
	}
	if bob := a.member(t, s.bob, s.globex, s.bobMember); bob.PrivateChannelsAsOnlyMember == nil || *bob.PrivateChannelsAsOnlyMember != 1 {
		t.Errorf("bob is the only member of %v private channels, want 1", bob.PrivateChannelsAsOnlyMember)
	}
	if got := a.call(t, s.bob, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.bobMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodGet, conversationPath(s.globex, s.copy.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the empty copy: status %d, body %q", got.status, got.body)
	}
	eventually(t, "acme's side ends", func() bool { return a.conversation(t, s.ada, s.acme, s.launch.Id).Shared == nil })
}

// The copy of a message can arrive before the copy of who belongs to the channel, or after its author left: the
// stand-in that is its author belongs to no conversation then and counts as a former member, whom everybody who sees
// the whole space sees. A copy that names a former one again does not bring them back.
func TestTheAuthorOfACopyIsShownWithoutTheChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	a.say(t, s.tim, s.globex, s.copy.Id, "before the link")
	if got := a.call(t, s.tim, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.timMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	a.linked(t, s)
	copied := a.copied(t, s.mia, s.acme, s.launch.Id, "tim's message in acme", saying("before the link"))
	if copied.Author.Kind != openapi.MemberKindExternal || copied.Author.Name != "Tim" {
		t.Fatalf("tim's message in acme is by %+v", copied.Author)
	}
	// Mia sees whoever wrote in the channel, whether or not the copy of who belongs to it has arrived yet.
	if tim := a.member(t, s.mia, s.acme, copied.Author.Id); tim.Name != "Tim" {
		t.Errorf("mia sees tim's stand-in as %+v", tim)
	}
	eventually(t, "bob in acme's channel", func() bool {
		_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Bob")
		return ok
	})
	if _, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim"); ok {
		t.Error("tim, who left before the link, is in acme's channel")
	}
	// Whichever of the two copies came first, tim belongs to nothing shared and is a former member.
	if tim := a.member(t, s.mia, s.acme, copied.Author.Id); tim.Status != openapi.MemberStatusRemoved {
		t.Errorf("tim, who left before the link, is %s in acme", tim.Status)
	}

	// Once tim counts as gone in acme, a reaction to his message there does not bring him back.
	a.addTo(t, s.bob, s.globex, s.copy.Id, s.timMember)
	eventually(t, "tim in acme's channel again", func() bool {
		_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	if got := a.call(t, s.tim, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.timMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave again: status %d, body %q", got.status, got.body)
	}
	eventually(t, "tim gone from acme", func() bool {
		return a.member(t, s.ada, s.acme, copied.Author.Id).Status == openapi.MemberStatusRemoved
	})
	original := a.copied(t, s.bob, s.globex, s.copy.Id, "tim's message in globex", saying("before the link"))
	if got := a.call(t, s.bob, http.MethodPut, messagePath(s.globex, s.copy.Id, original.Id)+"/reactions/%F0%9F%91%8D", nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, "bob's reaction in acme", func(message openapi.Message) bool {
		return message.Id == copied.Id && len(message.Reactions) == 1
	})
	if tim := a.member(t, s.ada, s.acme, copied.Author.Id); tim.Status != openapi.MemberStatusRemoved {
		t.Errorf("after the reaction, tim's stand-in is %s", tim.Status)
	}
}

// copyAgain queues a job that copies a message into the other space and waits until it has run: a job that read the
// message as the test has put it, at a moment a job could have read it, and runs after the others.
func (a *app) copyAgain(t *testing.T, space openapi.Space, message uuid.UUID) {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	inserted, err := jobs.Insert(context.Background(), chat.SharedMessageArgs{SpaceID: space.Id, MessageID: message}, nil)
	if err != nil {
		t.Fatalf("queue copy of message: %v", err)
	}
	eventually(t, "the copy job queued by the test", func() bool {
		return a.count(t, "select count(*) from river.river_job where id = $1 and state = 'completed'", inserted.Job.ID) == 1
	})
}

// A message deleted right after it was sent does not come back in the other space, nor its file: the job that saw it
// deleted leaves a tombstone, and a job that read it before the deletion and runs after that one copies nothing.
func TestAMessageDeletedBeforeItWasCopiedStaysGone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	secret := a.upload(t, s.tim, s.globex, s.copy.Id, "secret.txt", []byte("hunter2"))
	said := a.sayWith(t, s.tim, s.globex, s.copy.Id, "the password, sorry", secret.Id)
	if got := a.call(t, s.tim, http.MethodDelete, messagePath(s.globex, s.copy.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	a.linked(t, s)
	a.copiesWorked(t, said.Id)
	if n := a.count(t, "select count(*) from message_copies where space_id = $1 and original_id = $2 and message_id is null", s.acme.Id, said.Id); n != 1 {
		t.Fatalf("acme holds %d tombstones of the message, want 1", n)
	}

	// What a job read that came before the deletion: the message as sent, with its released file.
	a.sql(t, "update messages set deleted_at = null, body = 'the password, sorry' where space_id = $1 and id = $2", s.globex.Id, said.Id)
	a.sql(t, "update files set deleted_at = null, status = 'released' where space_id = $1 and id = $2", s.globex.Id, secret.Id)
	a.copyAgain(t, s.globex, said.Id)
	if n := a.count(t, "select count(*) from messages where space_id = $1 and peer_message_id = $2", s.acme.Id, said.Id); n != 0 {
		t.Errorf("acme holds %d copies of the deleted message", n)
	}
	if n := a.count(t, "select count(*) from files where space_id = $1 and original_id = $2", s.acme.Id, secret.Id); n != 0 {
		t.Errorf("acme holds %d copies of the deleted message's file", n)
	}
}

// A job that read a message while its file was still in the scan does not take the file from the copy that a later
// job has given it: a copy loses only a file the original has lost.
func TestAnOlderReadOfAMessageLeavesTheFilesOfItsCopy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	plan := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", []byte("the plan for the launch"))
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", plan.Id)
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the plan with its file in globex", func(message openapi.Message) bool {
		return message.Body == "the plan" && len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
	})
	a.copiesWorked(t, said.Id)

	// What a job read before the scan released the file, at the revision the copy shows.
	a.sql(t, "update files set status = 'scanning' where space_id = $1 and id = $2", s.acme.Id, plan.Id)
	a.copyAgain(t, s.acme, said.Id)
	a.sql(t, "update files set status = 'released' where space_id = $1 and id = $2", s.acme.Id, plan.Id)
	if n := a.count(t, "select count(*) from files where space_id = $1 and id = $2 and deleted_at is null", s.globex.Id, copy.Attachments[0].Id); n != 1 {
		t.Error("the older read took the file from the copy")
	}
}

// A reply under a root from before the connection that was deleted since reaches the other space under the root's
// placeholder, deleted as it is there, and the reply waits for no copy of the root that never comes.
func TestAReplyUnderADeletedOlderRootArrivesWithThePlaceholder(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	// Before acme's side is linked: nothing of this is copied unless a reply needs it.
	root := a.say(t, s.ada, s.acme, s.launch.Id, "an old question")
	a.reply(t, s.mia, s.acme, s.launch.Id, root.Id, "an old answer")
	if got := a.call(t, s.ada, http.MethodDelete, messagePath(s.acme, s.launch.Id, root.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the root: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	a.linked(t, s)
	a.copiesWorked(t, root.Id)
	scribe := a.bot(t, s.bob, s.globex, "Scribe")
	a.addTo(t, s.bob, s.globex, s.copy.Id, scribe.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, s.bob, s.globex, scribe.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}}).Subscription

	a.reply(t, s.mia, s.acme, s.launch.Id, root.Id, "a new answer")
	placeholder := a.copied(t, s.tim, s.globex, s.copy.Id, "the root's placeholder in globex", func(message openapi.Message) bool {
		return message.DeletedAt != nil && message.Body == "" && message.Thread != nil && message.Thread.ReplyCount == 1
	})
	if replies := a.replies(t, s.tim, s.globex, s.copy.Id, placeholder.Id, ""); len(replies) != 1 || replies[0].Body != "a new answer" {
		t.Errorf("the placeholder holds %v, want the new answer", replies)
	}
	// The bot of globex hears of the reply, and of no placeholder of something nobody there could read.
	eventually(t, "every call of globex's subscription made", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending'", subscription.Id) == 0
	})
	var bodies []string
	for _, got := range receiver.of(openapi.CallMessageCreated) {
		if got.call.Message != nil {
			bodies = append(bodies, got.call.Message.Body)
		}
	}
	if !slices.Equal(bodies, []string{"a new answer"}) {
		t.Errorf("the bot of globex heard of %q, want only the new answer", bodies)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = $1 and args->>'messageId' = $2 and args ? 'root'",
		chat.SharedMessageArgs{}.Kind(), root.Id.String()); n != 0 {
		t.Errorf("%d jobs were queued to copy the deleted root", n)
	}
}

// A person who deletes their account is forgotten wherever they have a stand-in, also once the space they took part
// from has removed its copy, and with it every link to the other space.
func TestTheStandInOfADeletedAccountIsForgottenAfterTheCopyIsGone(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	a.say(t, s.tim, s.globex, s.copy.Id, "before we go")
	a.copied(t, s.ada, s.acme, s.launch.Id, "tim's message in acme", saying("before we go"))
	for _, member := range []uuid.UUID{s.timMember, s.bobMember} {
		who := s.tim
		if member == s.bobMember {
			who = s.bob
		}
		if got := a.call(t, who, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", member.String()), nil); got.status != http.StatusNoContent {
			t.Fatalf("leave: status %d, body %q", got.status, got.body)
		}
	}
	eventually(t, "globex's copy and its links are gone", func() bool {
		return a.count(t, "select count(*) from shared_conversations where space_id = $1", s.globex.Id) == 0
	})
	// Where somebody has stand-ins the schema tells only for an account that is being deleted.
	if n := a.count(t, "select count(*) from nacho_spaces_with_stand_ins_of($1)", s.tim.id); n != 0 {
		t.Errorf("the schema names %d spaces with stand-ins of a live account", n)
	}

	a.holdDeletions(t)
	if deleted := a.deleteAccount(t, s.tim, s.tim.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if n := a.count(t, "select count(*) from nacho_spaces_with_stand_ins_of($1)", s.tim.id); n != 1 {
		t.Errorf("the schema names %d spaces with stand-ins of the account being deleted, want acme", n)
	}
	if err := a.finishDeletion(t, s.tim); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	eventually(t, "acme forgets tim's stand-in", func() bool {
		member := a.member(t, s.ada, s.acme, timThere.Id)
		return member.Name == "" && member.Status == openapi.MemberStatusRemoved && member.AvatarUrl == nil
	})
	if n := a.count(t, "select count(*) from external_members where member_id = $1 and peer_account_id is not null", timThere.Id); n != 0 {
		t.Error("acme still holds the ID of tim's account")
	}
}

// A copy that read a person before they began to delete their account does not name them after it began: the stand-in
// it makes for them is forgotten from the start, whatever becomes of the deletion's own jobs.
func TestAStandInMadeAfterItsAccountBeganToGoHasNoName(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.acceptedSharing(t)
	said := a.say(t, s.tim, s.globex, s.copy.Id, "a last word")
	if deleted := a.deleteAccount(t, s.tim, s.tim.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	// The deletion itself waits: only the copy runs, and reads tim as he was.
	a.sql(t, "update river.river_job set state = 'scheduled', scheduled_at = now() + interval '1 day' where kind = 'account_delete'")
	a.startWorker(t)
	a.linked(t, s)
	copied := a.copied(t, s.ada, s.acme, s.launch.Id, "tim's message in acme", saying("a last word"))
	a.copiesWorked(t, said.Id)
	if copied.Author.Name != "" || copied.Author.Kind != openapi.MemberKindExternal {
		t.Errorf("tim's message in acme is by %+v, want a stand-in without a name", copied.Author)
	}
	if n := a.count(t, "select count(*) from external_members where member_id = $1 and forgotten and peer_account_id is null", copied.Author.Id); n != 1 {
		t.Error("the stand-in is not forgotten")
	}
}

// Somebody who was a member of the space that shared the channel, took part through the other space's copy since, and
// comes back takes part as that member again: they take their stand-in's place in the channel and leave the copy
// (3.27), instead of being in the channel twice.
func TestAMemberWhoComesBackTakesTheStandInsPlace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eventually(t, "tim in acme's channel", func() bool {
		_, ok := a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	// Tim joins acme (his stand-in becomes his membership), is removed again, and globex takes him back into its copy.
	timInAcme := a.join(t, s.ada, s.acme, s.tim, "member").Id
	eventually(t, "tim leaves globex's copy", func() bool {
		return !slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	})
	if got := a.call(t, s.ada, http.MethodDelete, memberPath(s.acme, timInAcme), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove tim from acme: status %d, body %q", got.status, got.body)
	}
	a.addTo(t, s.bob, s.globex, s.copy.Id, s.timMember)
	var timThere openapi.MemberRef
	eventually(t, "tim's new stand-in in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})

	// He comes back to acme under the member ID he had, and a job puts him in his stand-in's place.
	if back := a.join(t, s.ada, s.acme, s.tim, "member"); back.Id != timInAcme {
		t.Fatalf("tim comes back as %s, want %s", back.Id, timInAcme)
	}
	eventually(t, "tim in acme's channel as its member, in place of his stand-in", func() bool {
		members := a.channelMembers(t, s.ada, s.acme, s.launch.Id)
		return slices.ContainsFunc(members, func(member openapi.ConversationMember) bool { return member.Member.Id == timInAcme }) &&
			!slices.ContainsFunc(members, func(member openapi.ConversationMember) bool { return member.Member.Id == timThere.Id })
	})
	eventually(t, "tim leaves globex's copy again", func() bool {
		return !slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	})
	if standIn := a.member(t, s.ada, s.acme, timThere.Id); standIn.Status != openapi.MemberStatusRemoved {
		t.Errorf("tim's stand-in is %s, want a former member", standIn.Status)
	}
}

// Somebody of the other space who is a member of the space that shared the channel as well, by whatever way that came
// about, is not mirrored as a stand-in there: the next copy of the members puts them in as that member and has the copy
// let go of them.
func TestTheCopyOfTheMembersMovesAPersonOfBothSpacesToWhereTheChannelBegan(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	membersCopied := func() {
		t.Helper()
		eventually(t, "the copies of the members", func() bool {
			return a.count(t, "select count(*) from river.river_job where kind = $1 and state <> 'completed'", chat.SharedMembersArgs{}.Kind()) == 0
		})
	}
	inCopy := func() bool {
		return slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	}
	// A membership of tim in acme that no hand-off saw, deactivated first: that is no active member of acme, and he
	// goes on taking part through globex. Anything that copies the members again will do: tim's name in globex.
	timInAcme := uuid.New()
	a.sql(t, "insert into memberships (space_id, id, account_id, role, status) values ($1, $2, $3, 'member', 'deactivated')", s.acme.Id, timInAcme, s.tim.id)
	if got := a.call(t, s.tim, http.MethodPatch, memberPath(s.globex, s.timMember), object{"displayName": "Timothy"}); got.status >= 300 {
		t.Fatalf("rename: status %d, body %q", got.status, got.body)
	}
	membersCopied()
	if !inCopy() {
		t.Fatal("a deactivated membership in acme took tim out of globex's copy")
	}
	a.sql(t, "update memberships set status = 'active' where space_id = $1 and id = $2", s.acme.Id, timInAcme)
	if got := a.call(t, s.tim, http.MethodPatch, memberPath(s.globex, s.timMember), object{"displayName": "Tim"}); got.status >= 300 {
		t.Fatalf("rename: status %d, body %q", got.status, got.body)
	}
	eventually(t, "tim in acme's channel as its member", func() bool {
		return slices.ContainsFunc(a.channelMembers(t, s.ada, s.acme, s.launch.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == timInAcme
		})
	})
	eventually(t, "tim leaves globex's copy", func() bool { return !inCopy() })
	if slices.ContainsFunc(a.channelMembers(t, s.ada, s.acme, s.launch.Id), func(member openapi.ConversationMember) bool { return member.Member.Id == timThere.Id }) {
		t.Error("tim's stand-in is still in acme's channel")
	}
	// Globex's copy shows him as one of acme's people now.
	eventually(t, "tim as acme's stand-in in globex's copy", func() bool {
		standIn, ok := a.standIn(t, s.bob, s.globex, s.copy.Id, "Tim")
		return ok && standIn.ExternalSpace != nil && *standIn.ExternalSpace == "Acme"
	})
}

// A reply reaches the copy of its root although the deletion of the root got there first and the copy had no answers
// yet: deleted on both sides, the root holds its thread there as it does where it was written.
func TestAReplyReachesTheCopyOfARootDeletedBeforeIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	eventually(t, "mia in globex's copy", func() bool {
		_, ok := a.standIn(t, s.tim, s.globex, s.copy.Id, "Mia")
		return ok
	})
	root := a.say(t, s.ada, s.acme, s.launch.Id, "a question")
	rootCopy := a.copied(t, s.tim, s.globex, s.copy.Id, "the question in globex", saying("a question"))
	a.copiesWorked(t, root.Id)

	// Globex stays locked: a copy that changes a stand-in there waits, one that changes none goes on.
	ctx := context.Background()
	held, err := a.database.Owner(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = held.Rollback(ctx) }()
	if _, err := held.Exec(ctx, "select 1 from spaces where id = $1 for no key update", s.globex.Id); err != nil {
		t.Fatal(err)
	}
	// Mia's new name makes the copy of her reply wait ...
	if got := a.call(t, s.mia, http.MethodPatch, memberPath(s.acme, s.miaMember), object{"displayName": "Mia M."}); got.status >= 300 {
		t.Fatalf("rename: status %d, body %q", got.status, got.body)
	}
	reply := a.reply(t, s.mia, s.acme, s.launch.Id, root.Id, "an answer")
	eventually(t, "the copies that change mia's stand-in wait", func() bool {
		return a.count(t, `select count(distinct l.pid) from pg_locks l join pg_stat_activity s on s.pid = l.pid
		                   where not l.granted and s.datname = current_database()`) >= 2
	})
	// ... while the deletion of the root, whose author's stand-in stays as it is, reaches globex first.
	if got := a.call(t, s.ada, http.MethodDelete, messagePath(s.acme, s.launch.Id, root.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the root: status %d, body %q", got.status, got.body)
	}
	eventually(t, "the copy of the root deleted before the reply", func() bool {
		return a.count(t, "select count(*) from messages where space_id = $1 and id = $2 and deleted_at is not null and reply_count = 0", s.globex.Id, rootCopy.Id) == 1
	})
	if err := held.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	a.copiesWorked(t, reply.Id)
	if replies := a.replies(t, s.tim, s.globex, s.copy.Id, rootCopy.Id, ""); len(replies) != 1 || replies[0].Body != "an answer" {
		t.Errorf("the deleted root in globex holds %v, want the answer", replies)
	}
}

// A job whose reading of a message is older than the revision its copy shows changes nothing of the copy's files: a
// file released and removed again before any copy took it does not arrive with a job that read it released.
func TestAnOlderRevisionChangesNothingOfTheFilesOfACopy(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	release := a.holdScans()
	defer close(release)
	s := a.sharing(t)
	plan := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", []byte("the plan for the launch"))
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", plan.Id)
	a.copied(t, s.tim, s.globex, s.copy.Id, "the plan in globex, its file still in the scan", func(message openapi.Message) bool {
		return message.Body == "the plan" && len(message.Attachments) == 0
	})
	// The file goes while it is still in the scan: no copy ever has it.
	if got := a.call(t, s.ada, http.MethodDelete, filePath(s.acme, plan.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the file: status %d, body %q", got.status, got.body)
	}
	a.copiesWorked(t, said.Id)

	// What a job read in between: the file released, at the revision before its removal.
	a.sql(t, "update files set status = 'released', deleted_at = null where space_id = $1 and id = $2", s.acme.Id, plan.Id)
	a.sql(t, "update messages set revision = revision - 1 where space_id = $1 and id = $2", s.acme.Id, said.Id)
	a.copyAgain(t, s.acme, said.Id)
	if n := a.count(t, "select count(*) from files where space_id = $1 and original_id = $2", s.globex.Id, plan.Id); n != 0 {
		t.Errorf("globex holds %d copies of the file the older reading saw", n)
	}
}

// A bot of one space hears of what the other space says in a shared channel as of every message of its conversation
// (3.26): the copies come, change, go and get reactions from the stand-ins that wrote and reacted, and the stand-ins
// come and go like members.
func TestABotHearsOfWhatTheOtherSpaceSaysInASharedChannel(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	bot := a.bot(t, s.ada, s.acme, "Watcher")
	a.addTo(t, s.ada, s.acme, s.launch.Id, bot.Id)
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, s.ada, s.acme, bot.Id, object{"url": receiver.url, "eventTypes": allEventTypes}).Subscription
	var timThere, bobThere openapi.MemberRef
	eventually(t, "globex's people in acme's channel", func() bool {
		var ok1, ok2 bool
		timThere, ok1 = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		bobThere, ok2 = a.standIn(t, s.ada, s.acme, s.launch.Id, "Bob")
		return ok1 && ok2
	})
	heard := func(kind openapi.EventCallType, want func(openapi.EventCall) bool) openapi.EventCall {
		t.Helper()
		var found openapi.EventCall
		eventually(t, "the bot hears "+string(kind), func() bool {
			for _, got := range receiver.of(kind) {
				if want(got.call) {
					found = got.call
					return true
				}
			}
			return false
		})
		return found
	}
	by := func(call openapi.EventCall, member uuid.UUID) bool {
		return call.ActorId != nil && *call.ActorId == member
	}

	said := a.say(t, s.tim, s.globex, s.copy.Id, "hello from globex")
	created := heard(openapi.CallMessageCreated, func(call openapi.EventCall) bool {
		return call.Message != nil && call.Message.Body == "hello from globex"
	})
	if !by(created, timThere.Id) || created.Message.Author.Id != timThere.Id {
		t.Errorf("the copy came by %v, written by %s, want tim's stand-in %s", created.ActorId, created.Message.Author.Id, timThere.Id)
	}
	copyID := created.Message.Id

	if got := a.call(t, s.bob, http.MethodPut, messagePath(s.globex, s.copy.Id, said.Id)+"/reactions/%F0%9F%91%8D", nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	reacted := heard(openapi.CallReactionAdded, func(call openapi.EventCall) bool { return call.Message != nil && call.Message.Id == copyID })
	if !by(reacted, bobThere.Id) || reacted.Reaction == nil || reacted.Reaction.Emoji != "👍" {
		t.Errorf("the reaction came as %+v by %v, want 👍 by bob's stand-in", reacted.Reaction, reacted.ActorId)
	}
	if got := a.call(t, s.bob, http.MethodDelete, messagePath(s.globex, s.copy.Id, said.Id)+"/reactions/%F0%9F%91%8D", nil); got.status >= 300 {
		t.Fatalf("take back the reaction: status %d, body %q", got.status, got.body)
	}
	unreacted := heard(openapi.CallReactionRemoved, func(call openapi.EventCall) bool { return call.Message != nil && call.Message.Id == copyID })
	if !by(unreacted, bobThere.Id) {
		t.Errorf("the reaction went by %v, want bob's stand-in", unreacted.ActorId)
	}

	// A mention of the bot's stand-in in globex mentions the bot in acme.
	var botThere openapi.MemberRef
	eventually(t, "the bot in globex's copy", func() bool {
		var ok bool
		botThere, ok = a.standIn(t, s.tim, s.globex, s.copy.Id, "Watcher")
		return ok
	})
	a.say(t, s.tim, s.globex, s.copy.Id, "ask <@"+botThere.Id.String()+">")
	heard(openapi.CallBotMentioned, func(call openapi.EventCall) bool { return by(call, timThere.Id) })

	// A file removed from a message changes its copy.
	plan := a.upload(t, s.tim, s.globex, s.copy.Id, "plan.txt", []byte("the plan of globex"))
	notes := a.upload(t, s.tim, s.globex, s.copy.Id, "notes.txt", []byte("notes of globex"))
	withFiles := a.sayWith(t, s.tim, s.globex, s.copy.Id, "two files", plan.Id, notes.Id)
	filesCopy := a.copied(t, s.ada, s.acme, s.launch.Id, "both files in acme", func(message openapi.Message) bool {
		return message.Body == "two files" && len(message.Attachments) == 2
	})
	a.copiesWorked(t, withFiles.Id)
	if got := a.call(t, s.tim, http.MethodDelete, filePath(s.globex, notes.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove the file: status %d, body %q", got.status, got.body)
	}
	fileGone := heard(openapi.CallMessageChanged, func(call openapi.EventCall) bool { return call.Message != nil && call.Message.Id == filesCopy.Id })
	if !by(fileGone, timThere.Id) {
		t.Errorf("the removal of the file came by %v, want tim's stand-in", fileGone.ActorId)
	}

	if got := a.call(t, s.tim, http.MethodPatch, messagePath(s.globex, s.copy.Id, said.Id), object{"body": "hello again"}); got.status >= 300 {
		t.Fatalf("edit: status %d, body %q", got.status, got.body)
	}
	changed := heard(openapi.CallMessageChanged, func(call openapi.EventCall) bool { return call.Message != nil && call.Message.Id == copyID })
	if !by(changed, timThere.Id) {
		t.Errorf("the edit came by %v, want tim's stand-in", changed.ActorId)
	}
	if got := a.call(t, s.tim, http.MethodDelete, messagePath(s.globex, s.copy.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	deleted := heard(openapi.CallMessageDeleted, func(call openapi.EventCall) bool { return call.Message != nil && call.Message.Id == copyID })
	if !by(deleted, timThere.Id) {
		t.Errorf("the deletion came by %v, want tim's stand-in", deleted.ActorId)
	}

	// Tim leaves globex's copy and bob takes him back in.
	if got := a.call(t, s.tim, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", s.timMember.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	heard(openapi.CallMemberLeft, func(call openapi.EventCall) bool { return call.Member != nil && call.Member.Id == timThere.Id })
	a.addTo(t, s.bob, s.globex, s.copy.Id, s.timMember)
	heard(openapi.CallMemberJoined, func(call openapi.EventCall) bool { return call.Member != nil && call.Member.Id == timThere.Id })

	// Each was told once.
	eventually(t, "every call of the subscription made", func() bool {
		return a.count(t, "select count(*) from event_deliveries where subscription_id = $1 and state = 'pending'", subscription.Id) == 0
	})
	for kind, want := range map[openapi.EventCallType]int{
		openapi.CallMessageCreated: 1, openapi.CallReactionAdded: 1, openapi.CallReactionRemoved: 1, openapi.CallMessageChanged: 1,
		openapi.CallMessageDeleted: 1,
	} {
		n := 0
		for _, got := range receiver.of(kind) {
			if got.call.Message != nil && got.call.Message.Id == copyID {
				n++
			}
		}
		if n != want {
			t.Errorf("the bot heard %d calls of %s for the copy, want %d", n, kind, want)
		}
	}
}
