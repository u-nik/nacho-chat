//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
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
	created := into[openapi.ChannelInvitation](t, a.call(t, who, http.MethodPost, spacePath(space, "/channel-invitations"), object{"conversationId": conversation}), http.StatusCreated)
	if created.Url == nil || !strings.HasPrefix(*created.Url, a.origin+"/channel-invitations/") {
		t.Fatalf("channel invitation carries the address %v", created.Url)
	}
	return created, strings.TrimPrefix(*created.Url, a.origin+"/channel-invitations/")
}

func (a *app) sharing(t *testing.T) sharing {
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
	accepted := into[openapi.SharedChannelCreated](t, a.call(t, s.bob, http.MethodPost, spacePath(s.globex, "/shared-channels"),
		object{"token": s.invitationToken, "name": "acme-launch", "memberIds": []uuid.UUID{s.timMember}}), http.StatusCreated)
	if len(accepted.SkippedMemberIds) != 0 || accepted.SharedChannel.Origin || accepted.SharedChannel.SpaceName != "Acme" {
		t.Fatalf("the acceptance answers %+v", accepted)
	}
	s.copy = accepted.Conversation
	if s.copy.Kind != openapi.Private || s.copy.Shared == nil || s.copy.Shared.Origin {
		t.Fatalf("the copy is %+v", s.copy)
	}
	a.startWorker(t)
	eventually(t, "the channel of acme is linked", func() bool {
		shared := a.conversation(t, s.ada, s.acme, s.launch.Id).Shared
		return shared != nil && shared.Origin && shared.SpaceName == "Globex"
	})
	return s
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

// copied waits for the copy of a message to be what want says.
func (a *app) copied(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID, what string, want func(openapi.Message) bool) openapi.Message {
	t.Helper()
	var found openapi.Message
	eventually(t, what, func() bool {
		for _, item := range a.history(t, who, space, conversation, "") {
			if item.Id == message && want(item) {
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

	// A message with a mention of the other space's person, as acme knows them.
	said := a.say(t, s.ada, s.acme, s.launch.Id, "hello <@"+timThere.Id.String()+"> and <#"+s.launch.Id.String()+">")
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, said.Id, "the message in globex", func(openapi.Message) bool { return true })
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
	answered := a.reply(t, s.tim, s.globex, s.copy.Id, said.Id, "on it")
	eventually(t, "the answer in acme", func() bool {
		replies := a.replies(t, s.ada, s.acme, s.launch.Id, said.Id, "")
		return len(replies) == 1 && replies[0].Id == answered.Id && replies[0].Author.Id == timThere.Id && replies[0].Body == "on it"
	})
	if got := a.call(t, s.tim, http.MethodPut, messagePath(s.globex, s.copy.Id, said.Id)+"/reactions/%F0%9F%91%8D", nil); got.status >= 300 {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.ada, s.acme, s.launch.Id, said.Id, "the reaction in acme", func(message openapi.Message) bool {
		return len(message.Reactions) == 1 && message.Reactions[0].Emoji == "👍" && message.Reactions[0].Count == 1
	})

	// An edit and a deletion of the author's space follow.
	if got := a.call(t, s.ada, http.MethodPatch, messagePath(s.acme, s.launch.Id, said.Id), object{"body": "hello everybody"}); got.status != http.StatusOK {
		t.Fatalf("edit: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, said.Id, "the edit in globex", func(message openapi.Message) bool {
		return message.Body == "hello everybody" && message.EditedAt != nil && len(message.Reactions) == 1
	})
	gone := a.say(t, s.ada, s.acme, s.launch.Id, "a mistake")
	a.copied(t, s.tim, s.globex, s.copy.Id, gone.Id, "the second message in globex", func(openapi.Message) bool { return true })
	if got := a.call(t, s.ada, http.MethodDelete, messagePath(s.acme, s.launch.Id, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, gone.Id, "the deletion in globex", func(message openapi.Message) bool { return message.DeletedAt != nil })

	// Nobody of globex changes acme's message, and acme's people are nobody to put anywhere in globex.
	if got := a.call(t, s.bob, http.MethodPatch, messagePath(s.globex, s.copy.Id, said.Id), object{"body": "taken over"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob edits the copy of ada's message: status %d, body %q", got.status, got.body)
	}
	general := a.mainChannel(t, s.bob, s.globex)
	if got := a.call(t, s.bob, http.MethodPut, conversationPath(s.globex, general.Id, "/members/", adaHere.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob puts ada's stand-in into a channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodDelete, conversationPath(s.globex, s.copy.Id, "/members/", adaHere.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob takes ada's stand-in out of the copy: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.bob, http.MethodPatch, memberPath(s.globex, adaHere.Id), object{"status": "deactivated"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("bob deactivates ada's stand-in: status %d, body %q", got.status, got.body)
	}

	// Each space finds the message in its own search.
	found := into[openapi.SearchResultList](t, a.call(t, s.tim, http.MethodGet, spacePath(s.globex, "/messages?query=everybody"), nil), http.StatusOK)
	if len(found.Items) != 1 || found.Items[0].Message.Id != said.Id {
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
	after := a.say(t, s.ada, s.acme, s.launch.Id, "anybody there?")
	if slices.ContainsFunc(a.history(t, s.tim, s.globex, s.copy.Id, ""), func(message openapi.Message) bool { return message.Id == after.Id }) {
		t.Error("a message after the end reached globex")
	}
	if got := a.call(t, s.bob, http.MethodGet, "/api/v1/channel-invitations/"+s.invitationToken, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("the used invitation: status %d, body %q", got.status, got.body)
	}
}

// A file sent in a shared channel reaches the other space as a file of its own, once it is released there.
func TestTheFilesOfASharedChannelAreCopied(t *testing.T) {
	a := newApp(t)
	s := a.sharing(t)
	content := []byte("the plan for the launch")
	file := a.upload(t, s.ada, s.acme, s.launch.Id, "plan.txt", content)
	said := a.sayWith(t, s.ada, s.acme, s.launch.Id, "the plan", file.Id)
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, said.Id, "the file in globex", func(message openapi.Message) bool {
		return len(message.Attachments) == 1 && message.Attachments[0].Status == openapi.Released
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
}

// What a shared channel refuses: the main channel is not shared, a channel is shared once, a shared one is not
// archived, a member does not share, and the copy takes nobody who is a member of the other space as well.
func TestWhatASharedChannelRefuses(t *testing.T) {
	a := newApp(t)
	s := a.sharing(t)

	main := a.mainChannel(t, s.ada, s.acme)
	if got := a.call(t, s.ada, http.MethodPost, spacePath(s.acme, "/channel-invitations"), object{"conversationId": main.Id}); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("sharing the main channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, s.ada, http.MethodPost, spacePath(s.acme, "/channel-invitations"), object{"conversationId": s.launch.Id}); !got.failed(t, http.StatusConflict, "channel_shared") {
		t.Errorf("sharing a shared channel again: status %d, body %q", got.status, got.body)
	}
	launch := a.conversation(t, s.ada, s.acme, s.launch.Id)
	if got := a.call(t, s.ada, http.MethodPatch, conversationPath(s.acme, s.launch.Id), object{"archived": true}, ifMatch(launch.Etag)); !got.failed(t, http.StatusConflict, "channel_shared") {
		t.Errorf("archiving a shared channel: status %d, body %q", got.status, got.body)
	}
	other := a.channel(t, s.mia, s.acme, "mias", nil)
	if got := a.call(t, s.mia, http.MethodPost, spacePath(s.acme, "/channel-invitations"), object{"conversationId": other.Id}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member shares a channel: status %d, body %q", got.status, got.body)
	}

	// Somebody in both spaces takes part through acme, where the channel began.
	both := a.person(t, "both")
	a.join(t, s.ada, s.acme, both, "member")
	bothInGlobex := a.join(t, s.bob, s.globex, both, "member").Id
	if got := a.call(t, s.bob, http.MethodPut, conversationPath(s.globex, s.copy.Id, "/members/", bothInGlobex.String()), nil); !got.failed(t, http.StatusConflict, "member_of_other_space") {
		t.Errorf("adding somebody of both spaces to the copy: status %d, body %q", got.status, got.body)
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
	said := a.say(t, s.tim, s.globex, direct.Id, "a word in private")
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
	a.copied(t, s.ada, s.acme, copy.Id, said.Id, "the message in acme's direct message", func(message openapi.Message) bool {
		return message.Body == "a word in private"
	})
	answer := a.say(t, s.ada, s.acme, copy.Id, "back to you")
	a.copied(t, s.tim, s.globex, direct.Id, answer.Id, "the answer in globex", func(openapi.Message) bool { return true })

	// Mia shares the channel as well, but a group with the other space is not a direct message the two can have.
	miaHere, _ := a.standIn(t, s.tim, s.globex, s.copy.Id, "Mia")
	if got := a.call(t, s.tim, http.MethodPost, spacePath(s.globex, "/direct-conversations"), object{"memberIds": []uuid.UUID{adaHere.Id, miaHere.Id}}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a group direct message with the other space: status %d, body %q", got.status, got.body)
	}
}

// Somebody who took part from the other space and then joins the space that shared the channel becomes their stand-in
// there: what they wrote keeps its author, and they take part through that space alone.
func TestAStandInBecomesTheMemberOfWhoJoins(t *testing.T) {
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	said := a.say(t, s.tim, s.globex, s.copy.Id, "greetings from globex")
	a.copied(t, s.ada, s.acme, s.launch.Id, said.Id, "tim's message in acme", func(openapi.Message) bool { return true })

	joined := a.join(t, s.ada, s.acme, s.tim, "member")
	if joined.Id != timThere.Id || joined.Kind != openapi.MemberKindPerson || joined.ExternalSpace != nil {
		t.Fatalf("tim joins acme as %+v, want the member of his stand-in %s", joined, timThere.Id)
	}
	for _, message := range a.history(t, s.tim, s.acme, s.launch.Id, "") {
		if message.Id == said.Id && (message.Author.Id != joined.Id || message.Author.Kind != openapi.MemberKindPerson) {
			t.Errorf("tim's message in acme is by %+v", message.Author)
		}
	}
	// He takes part through acme, where the channel began: globex's copy lets him go.
	eventually(t, "tim leaves globex's copy", func() bool {
		return !slices.ContainsFunc(a.channelMembers(t, s.bob, s.globex, s.copy.Id), func(member openapi.ConversationMember) bool {
			return member.Member.Id == s.timMember
		})
	})
	answer := a.say(t, s.bob, s.globex, s.copy.Id, "welcome to acme, tim")
	a.copied(t, s.tim, s.acme, s.launch.Id, answer.Id, "bob's message for tim in acme", func(openapi.Message) bool { return true })
}

// A person who deletes their account is forgotten on the other side as well: their stand-in keeps what they wrote, as
// "Deleted user", without name, picture or the ID of their account.
func TestTheStandInOfADeletedAccountIsForgotten(t *testing.T) {
	a := newApp(t)
	s := a.sharing(t)
	var timThere openapi.MemberRef
	eventually(t, "tim in acme's channel", func() bool {
		var ok bool
		timThere, ok = a.standIn(t, s.ada, s.acme, s.launch.Id, "Tim")
		return ok
	})
	said := a.say(t, s.tim, s.globex, s.copy.Id, "before I go")
	a.copied(t, s.ada, s.acme, s.launch.Id, said.Id, "tim's message in acme", func(openapi.Message) bool { return true })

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
		if message.Id == said.Id && (message.Author.Id != timThere.Id || message.Author.Name != "") {
			t.Errorf("tim's message in acme is by %+v", message.Author)
		}
	}
}
