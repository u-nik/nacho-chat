//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func conversationMemberPath(space openapi.Space, conversation, member uuid.UUID) string {
	return conversationPath(space, conversation, "/members/", member.String())
}

func channelNames(conversations []openapi.Conversation) []string {
	found := []string{}
	for _, conversation := range conversations {
		found = append(found, conversation.Name)
	}
	slices.Sort(found)
	return found
}

// browse reads the public channels of a space, one entry per page, and so walks every cursor.
func (a *app) browse(t *testing.T, who *person, space openapi.Space, query string) []openapi.Conversation {
	t.Helper()
	var all []openapi.Conversation
	path := spacePath(space, "/channels?limit=1"+query)
	for range 100 {
		list := into[openapi.ConversationList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK)
		if len(list.Items) > 1 {
			t.Fatalf("a page of one holds %d channels", len(list.Items))
		}
		all = append(all, list.Items...)
		if list.NextCursor == nil {
			return all
		}
		path = spacePath(space, "/channels?limit=1"+query+"&cursor=", *list.NextCursor)
	}
	t.Fatal("the list of channels does not end")
	return nil
}

// audits counts the entries of an action in the audit log of a space.
func (a *app) audits(t *testing.T, space openapi.Space, action string) int {
	t.Helper()
	return a.count(t, "select count(*) from audit_events where space_id = $1 and action = $2", space.Id, action)
}

func (a *app) patchChannel(t *testing.T, who *person, space openapi.Space, channel openapi.Conversation, body object) answer {
	t.Helper()
	return a.call(t, who, http.MethodPatch, conversationPath(space, channel.Id), body, ifMatch(channel.Etag))
}

func TestANewSpaceHasItsMainChannelNamedInTheLanguageOfItsCreator(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")

	acme := a.space(t, ada, "acme")
	main := a.mainChannel(t, ada, acme)
	if main.Name != "general" || !main.IsDefault || main.Kind != openapi.Public || main.MemberCount != 1 {
		t.Fatalf("main channel = %+v", main)
	}
	if main.Membership == nil || main.Membership.UnreadCount != 0 || main.CreatedBy == nil || *main.CreatedBy != acme.Membership.MemberId {
		t.Errorf("the creator of the space is not in its main channel as its creator: %+v", main)
	}
	if len(main.Participants) != 0 || main.ArchivedAt != nil || main.LastSeq != 0 {
		t.Errorf("a fresh channel shows participants, an archive date or messages: %+v", main)
	}

	created := a.call(t, bob, http.MethodPost, "/api/v1/spaces", object{"name": "Werkstatt", "slug": "werkstatt"},
		map[string]string{"Accept-Language": "de-DE,de;q=0.9,en;q=0.5"})
	werkstatt := into[openapi.Space](t, created, http.StatusCreated)
	if got := a.mainChannel(t, bob, werkstatt); got.Name != "allgemein" {
		t.Errorf("main channel of a space created in German = %q, want allgemein", got.Name)
	}
}

func TestWhoComesAndGoesFollowsTheDefaultChannels(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	news := a.channel(t, ada, acme, "news", nil)
	plain := a.channel(t, ada, acme, "plain", nil)
	a.say(t, ada, acme, news.Id, "read this first")
	if got := a.patchChannel(t, ada, acme, news, object{"default": true}); got.status != http.StatusOK {
		t.Fatalf("make default: status %d, body %q", got.status, got.body)
	}

	bobMember := a.join(t, ada, acme, bob, "member")
	if got := channelNames(a.conversations(t, bob, acme)); !slices.Equal(got, []string{"general", "news"}) {
		t.Fatalf("a new member is in %v, want the default channels", got)
	}
	// What was said before somebody came is theirs to read, not theirs to catch up on.
	joined := a.conversation(t, bob, acme, news.Id)
	if joined.Membership == nil || joined.Membership.UnreadCount != 0 || joined.Membership.LastReadSeq != 1 || joined.MemberCount != 2 {
		t.Errorf("default channel for the new member = %+v", joined)
	}

	// Leaving the space ends the channels, not the direct conversations.
	cyMember := a.join(t, ada, acme, cy, "member")
	direct := into[openapi.Conversation](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{cyMember.Id}}), http.StatusCreated)
	if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, plain.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave the space: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, `select count(*) from conversation_members cm join conversations c on c.space_id = cm.space_id and c.id = cm.conversation_id
		where cm.member_id = $1 and c.kind in ('public', 'private')`, bobMember.Id); n != 0 {
		t.Errorf("somebody who left the space is still in %d channels", n)
	}
	for name, id := range map[string]uuid.UUID{"general": a.mainChannel(t, ada, acme).Id, "news": news.Id, "plain": plain.Id} {
		want := map[string]int{"general": 2, "news": 2, "plain": 1}[name]
		if got := a.conversation(t, ada, acme, id).MemberCount; got != want {
			t.Errorf("%s counts %d members after bob left, want %d", name, got, want)
		}
	}
	kept := a.conversation(t, cy, acme, direct.Id)
	if kept.MemberCount != 2 || len(kept.Participants) != 2 {
		t.Errorf("the direct conversation lost a participant with the membership: %+v", kept)
	}
	left := slices.IndexFunc(kept.Participants, func(ref openapi.MemberRef) bool { return ref.Id == bobMember.Id })
	if left < 0 || kept.Participants[left].Status != openapi.MemberStatusRemoved || kept.Participants[left].Name != "Bob" {
		t.Errorf("participants after bob left = %+v, want him listed as removed", kept.Participants)
	}

	// Whoever comes back is the same member, in the default channels again and still in what was said
	// between people; the channel they had joined by themselves is not theirs any more.
	if again := a.join(t, ada, acme, bob, "member"); again.Id != bobMember.Id {
		t.Fatalf("coming back made a new member %s, want %s", again.Id, bobMember.Id)
	}
	back := a.conversations(t, bob, acme)
	if got := channelNames(back); !slices.Equal(got, []string{"", "general", "news"}) {
		t.Errorf("after coming back bob is in %v, want the default channels and the direct conversation", got)
	}
}

func TestOnlyWhoMayCreatesChannels(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	create := func(who *person, name string) answer {
		return a.call(t, who, http.MethodPost, spacePath(acme, "/channels"), object{"name": name})
	}

	// A new space lets its members create channels; the switch takes it from them, not from admins.
	if !acme.Settings.MembersMayCreateChannels {
		t.Fatal("a new space does not let members create channels; the test assumes the default of the schema")
	}
	made := into[openapi.Conversation](t, create(bob, "bobs"), http.StatusCreated)
	if made.Kind != openapi.Public || made.MemberCount != 1 || made.Membership == nil || made.IsDefault || made.IsMain {
		t.Errorf("channel of a member = %+v", made)
	}
	if location := create(bob, "second").header.Get("Location"); !strings.HasPrefix(location, spacePath(acme, "/conversations/")) {
		t.Errorf("Location = %q, want the route of the conversation", location)
	}
	closed := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayCreateChannels": false}}, ifMatch(acme.Etag))
	if closed.status != http.StatusOK {
		t.Fatalf("close the switch: status %d, body %q", closed.status, closed.body)
	}
	if got := create(bob, "third"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("member creates a channel while members may not: status %d, body %q", got.status, got.body)
	}
	if got := create(cy, "admins"); got.status != http.StatusCreated {
		t.Errorf("admin creates a channel: status %d, body %q", got.status, got.body)
	}
	if n := a.audits(t, acme, "channel.created"); n != 3 {
		t.Errorf("%d channels in the audit log, want the 3 that were created", n)
	}

	// Names are unique in a space, whoever asks and whatever kind the other channel is.
	secret := a.call(t, ada, http.MethodPost, spacePath(acme, "/channels"), object{"name": "secret", "private": true})
	if got := into[openapi.Conversation](t, secret, http.StatusCreated); got.Kind != openapi.Private {
		t.Fatalf("private channel = %+v", got)
	}
	for _, name := range []string{"bobs", "secret", "general"} {
		if got := create(cy, name); !got.failed(t, http.StatusConflict, "channel_name_taken") {
			t.Errorf("second channel named %s: status %d, body %q", name, got.status, got.body)
		}
	}
	// Another space has names of its own.
	globex := a.space(t, bob, "globex")
	if got := a.call(t, bob, http.MethodPost, spacePath(globex, "/channels"), object{"name": "bobs"}); got.status != http.StatusCreated {
		t.Errorf("the same name in another space: status %d, body %q", got.status, got.body)
	}
}

func TestChannelNamesTopicsAndDescriptionsAreChecked(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	create := func(body object) answer {
		return a.call(t, ada, http.MethodPost, spacePath(acme, "/channels"), body)
	}

	for name, want := range map[string]string{
		"":                      "name: required",
		"   ":                   "name: required",
		"Loud":                  "name: invalid",
		"two words":             "name: invalid",
		"under_score":           "name: invalid",
		"dot.dot":               "name: invalid",
		"---":                   "name: invalid",
		"emoji-🎉":               "name: invalid",
		"line\nbreak":           "name: invalid",
		strings.Repeat("a", 81): "name: too_long",
		strings.Repeat("ä", 81): "name: too_long",
		"zero\u200bwidth":       "name: invalid",
		"decomposed-ä":         "name: invalid",
		"#hash":                 "name: invalid",
		"unassigned-\u0378":     "name: invalid",
		"private-\ue000":        "name: invalid",
		"title-\u01c5":          "name: invalid",
	} {
		got := create(object{"name": name})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("name %q: status %d, fields %v, want %s", name, got.status, got.fields(t), want)
		}
	}
	for _, name := range []string{"a", "team-42", "-dash-", "größe", "日本語", "7", strings.Repeat("ä", 80), "  padded  "} {
		got := into[openapi.Conversation](t, create(object{"name": name}), http.StatusCreated)
		if got.Name != strings.TrimSpace(name) {
			t.Errorf("name %q was stored as %q", name, got.Name)
		}
	}

	for name, tc := range map[string]struct {
		body object
		want string
	}{
		"topic of two lines":   {object{"name": "t1", "topic": "one\ntwo"}, "topic: invalid"},
		"topic too long":       {object{"name": "t2", "topic": strings.Repeat("x", 251)}, "topic: too_long"},
		"description too long": {object{"name": "t3", "description": strings.Repeat("x", 1001)}, "description: too_long"},
		"description with nul": {object{"name": "t4", "description": "a\x00b"}, "description: invalid"},
	} {
		got := create(tc.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{tc.want}) {
			t.Errorf("%s: status %d, fields %v, want %s", name, got.status, got.fields(t), tc.want)
		}
	}
	full := into[openapi.Conversation](t, create(object{
		"name": "full", "topic": "  " + strings.Repeat("t", 250) + " ", "description": "first\r\nsecond\n\n",
	}), http.StatusCreated)
	if full.Topic != strings.Repeat("t", 250) || full.Description != "first\nsecond" {
		t.Errorf("topic and description as stored = %q, %q", full.Topic, full.Description)
	}
}

func TestAPrivateChannelIsThereOnlyForItsMembers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "admin")
	secret := a.channel(t, bob, acme, "secret", object{"private": true})
	said := a.say(t, bob, acme, secret.Id, "between us")

	// Not for the owner of the space either, and not for an admin: every way to it answers as if it were
	// not there, exactly like a conversation that does not exist.
	nowhere := uuid.New()
	for _, outsider := range []*person{ada, cy} {
		for name, request := range map[string]struct {
			method string
			rest   string
			body   object
			header map[string]string
		}{
			"read":            {http.MethodGet, "", nil, nil},
			"change":          {http.MethodPatch, "", object{"topic": "mine"}, ifMatch(secret.Etag)},
			"delete":          {http.MethodDelete, "", nil, nil},
			"list members":    {http.MethodGet, "/members", nil, nil},
			"join":            {http.MethodPut, "/members/" + acme.Membership.MemberId.String(), nil, nil},
			"add somebody":    {http.MethodPut, "/members/" + cyMember.Id.String(), nil, nil},
			"remove somebody": {http.MethodDelete, "/members/" + bobMember.Id.String(), nil, nil},
			"read messages":   {http.MethodGet, "/messages", nil, nil},
			"say something":   {http.MethodPost, "/messages", object{"clientId": uuid.NewString(), "body": "hi"}, nil},
			"read a message":  {http.MethodGet, "/messages/" + said.Id.String(), nil, nil},
			"edit a message":  {http.MethodPatch, "/messages/" + said.Id.String(), object{"body": "changed"}, nil},
			"delete message":  {http.MethodDelete, "/messages/" + said.Id.String(), nil, nil},
			"set read state":  {http.MethodPut, "/read-state", object{"lastReadSeq": 0}, nil},
		} {
			extra := map[string]string{}
			for key, value := range request.header {
				extra[key] = value
			}
			got := a.call(t, outsider, request.method, conversationPath(acme, secret.Id, request.rest), request.body, extra)
			missing := a.call(t, outsider, request.method, conversationPath(acme, nowhere, request.rest), request.body, extra)
			if !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s: %s the private channel: status %d, body %q", outsider.name, name, got.status, got.body)
				continue
			}
			if withoutRequestID(t, got.body) != withoutRequestID(t, missing.body) {
				t.Errorf("%s: %s answers %q, a channel that does not exist %q", outsider.name, name, got.body, missing.body)
			}
		}
		if got := channelNames(a.browse(t, outsider, acme, "")); slices.Contains(got, "secret") {
			t.Errorf("%s finds the private channel among the channels to browse: %v", outsider.name, got)
		}
		if got := channelNames(a.conversations(t, outsider, acme)); slices.Contains(got, "secret") {
			t.Errorf("%s has the private channel among their conversations: %v", outsider.name, got)
		}
	}
	if got := a.history(t, bob, acme, secret.Id, ""); len(got) != 1 || got[0].Body != "between us" {
		t.Errorf("the attempts changed what was said: %+v", got)
	}

	// Its members add others; from then on it is theirs as well.
	added := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, secret.Id, cyMember.Id), nil)
	if got := into[openapi.ConversationMember](t, added, http.StatusCreated); got.Member.Id != cyMember.Id || got.Member.Name != "Cy" {
		t.Errorf("added member = %+v", got)
	}
	if got := a.conversation(t, cy, acme, secret.Id); got.MemberCount != 2 || got.Membership == nil || got.Membership.UnreadCount != 0 {
		t.Errorf("the channel for who was added = %+v", got)
	}
	if n := a.audits(t, acme, "channel.member_added"); n != 1 {
		t.Errorf("%d entries for the added member in the audit log, want 1", n)
	}
}

func TestAPublicChannelShowsItselfToEverybodyAndItsMessagesToItsMembers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	town := a.channel(t, ada, acme, "town", object{"topic": "Everything"})
	said := a.say(t, ada, acme, town.Id, "welcome")

	seen := a.conversation(t, bob, acme, town.Id)
	if seen.Membership != nil || seen.Name != "town" || seen.Topic != "Everything" || seen.MemberCount != 1 || seen.LastSeq != 1 {
		t.Fatalf("a public channel for somebody who has not joined = %+v", seen)
	}
	for name, got := range map[string]answer{
		"read messages":  a.call(t, bob, http.MethodGet, conversationPath(acme, town.Id, "/messages"), nil),
		"read a message": a.call(t, bob, http.MethodGet, conversationPath(acme, town.Id, "/messages/", said.Id.String()), nil),
		"say something":  a.call(t, bob, http.MethodPost, conversationPath(acme, town.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "hi"}),
		"set read state": a.call(t, bob, http.MethodPut, conversationPath(acme, town.Id, "/read-state"), object{"lastReadSeq": 1}),
		"change topic":   a.patchChannel(t, bob, acme, town, object{"topic": "Mine"}),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s without joining: status %d, body %q", name, got.status, got.body)
		}
	}
	members := into[openapi.ConversationMemberList](t, a.call(t, bob, http.MethodGet, conversationPath(acme, town.Id, "/members"), nil), http.StatusOK)
	if len(members.Items) != 1 || members.Items[0].Member.Name != "Ada" || members.NextCursor != nil {
		t.Errorf("members of a public channel as a non-member sees them = %+v", members)
	}

	// Joining is putting oneself in; doing it twice changes nothing.
	joined := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil)
	if got := into[openapi.ConversationMember](t, joined, http.StatusCreated); got.Member.Id != bobMember.Id {
		t.Errorf("joined = %+v", got)
	}
	if again := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil); again.status != http.StatusOK {
		t.Errorf("joining twice: status %d, body %q", again.status, again.body)
	}
	if got := a.conversation(t, bob, acme, town.Id); got.MemberCount != 2 || got.Membership == nil || got.Membership.LastReadSeq != 1 {
		t.Errorf("after joining = %+v", got)
	}
	if got := a.history(t, bob, acme, town.Id, ""); len(got) != 1 || got[0].Body != "welcome" {
		t.Errorf("history after joining = %+v", got)
	}
	if n := a.audits(t, acme, "channel.member_added"); n != 0 {
		t.Errorf("joining by oneself left %d entries in the audit log", n)
	}

	// Leaving is taking oneself out; who is not in cannot leave.
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, town.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, town.Id, bobMember.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("leaving twice: status %d, body %q", got.status, got.body)
	}
	if got := a.conversation(t, ada, acme, town.Id); got.MemberCount != 1 {
		t.Errorf("the channel counts %d members after bob left, want 1", got.MemberCount)
	}
}

func TestChannelsToBrowseAreListedByNameWithSearch(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	for _, name := range []string{"zebra", "design", "design-system", "alpha"} {
		a.channel(t, ada, acme, name, nil)
	}
	a.channel(t, ada, acme, "hidden-design", object{"private": true})
	old := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}

	listed := a.browse(t, bob, acme, "")
	names := []string{}
	for _, channel := range listed {
		names = append(names, channel.Name)
	}
	if want := []string{"alpha", "design", "design-system", "general", "old", "zebra"}; !slices.Equal(names, want) {
		t.Errorf("channels to browse = %v, want %v", names, want)
	}
	for _, channel := range listed {
		if joined := channel.Membership != nil; joined != (channel.Name == "general") {
			t.Errorf("%s: bob is shown as member = %t", channel.Name, joined)
		}
		if archived := channel.ArchivedAt != nil; archived != (channel.Name == "old") {
			t.Errorf("%s: shown as archived = %t", channel.Name, archived)
		}
	}
	for query, want := range map[string][]string{
		"&query=design": {"design", "design-system"},
		"&query=DESIGN": {"design", "design-system"},
		"&query=e":      {"design", "design-system", "general", "zebra"},
		"&query=nope":   {},
		"&query=":       {"alpha", "design", "design-system", "general", "old", "zebra"},
		"&query=%25":    {},
		"&query=_":      {},
	} {
		if got := channelNames(a.browse(t, bob, acme, query)); !slices.Equal(got, want) {
			t.Errorf("search %q = %v, want %v", query, got, want)
		}
	}
	for name, path := range map[string]string{
		"a query that is too long": "/channels?query=" + strings.Repeat("a", 81),
		"a query that is no text":  "/channels?query=%ff",
		"a cursor nobody gave out": "/channels?cursor=bm9uc2Vuc2U",
		"a limit out of range":     "/channels?limit=101",
	} {
		if got := a.call(t, bob, http.MethodGet, spacePath(acme, path), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

func TestReferencesToChannelsAreLookedUpTogetherAndShowOnlyWhatIsPublic(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	globex := a.space(t, eve, "globex")
	design := a.channel(t, ada, acme, "design", nil)
	old := a.channel(t, ada, acme, "old", nil)
	if got := a.patchChannel(t, ada, acme, old, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive: status %d, body %q", got.status, got.body)
	}
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	shared := a.channel(t, ada, acme, "shared", object{"private": true})
	if got := a.call(t, ada, http.MethodPut, conversationMemberPath(acme, shared.Id, bobMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("add bob to the private channel: status %d, body %q", got.status, got.body)
	}
	gone := a.channel(t, ada, acme, "gone", nil)
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	elsewhere := a.channel(t, eve, globex, "elsewhere", nil)

	lookup := func(who *person, space openapi.Space, ids ...uuid.UUID) answer {
		t.Helper()
		query := url.Values{}
		for _, id := range ids {
			query.Add("id", id.String())
		}
		return a.call(t, who, http.MethodGet, spacePath(space, "/channels?"+query.Encode()), nil)
	}
	// Of everything a text can name, bob gets the public channels, archived ones too; whatever is private,
	// deleted, a direct conversation, in another space or nothing at all is missing alike.
	found := into[openapi.ConversationList](t, lookup(bob, acme, secret.Id, design.Id, gone.Id, old.Id, shared.Id, direct.Id, elsewhere.Id, uuid.New()), http.StatusOK)
	if got := channelNames(found.Items); !slices.Equal(got, []string{"design", "old"}) || found.NextCursor != nil {
		t.Errorf("bob looks up references and gets %v, next %v", got, found.NextCursor)
	}
	for _, channel := range found.Items {
		if channel.Membership != nil {
			t.Errorf("%s: bob is shown as member", channel.Name)
		}
	}
	// The ids narrow whatever else the list is asked for, and page like it.
	if got := channelNames(into[openapi.ConversationList](t, a.call(t, bob, http.MethodGet,
		spacePath(acme, "/channels?query=des&id="+design.Id.String()+"&id="+old.Id.String()), nil), http.StatusOK).Items); !slices.Equal(got, []string{"design"}) {
		t.Errorf("ids with a query = %v", got)
	}
	if got := channelNames(a.browse(t, bob, acme, "&id="+design.Id.String()+"&id="+old.Id.String())); !slices.Equal(got, []string{"design", "old"}) {
		t.Errorf("ids page by page = %v", got)
	}
	// The other space's member learns nothing about acme's channels, not even through her own space.
	if got := lookup(eve, acme, design.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an outsider looks up references: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.ConversationList](t, lookup(eve, globex, design.Id, elsewhere.Id), http.StatusOK); !slices.Equal(channelNames(got.Items), []string{"elsewhere"}) {
		t.Errorf("acme's channel through globex: %v", channelNames(got.Items))
	}

	many := make([]uuid.UUID, 101)
	for i := range many {
		many[i] = uuid.New()
	}
	if got := into[openapi.ConversationList](t, lookup(bob, acme, many[:100]...), http.StatusOK); len(got.Items) != 0 {
		t.Errorf("a page of unknown ids found %v", channelNames(got.Items))
	}
	for name, got := range map[string]answer{
		"more ids than a page holds": lookup(bob, acme, many...),
		"an id that is none":         a.call(t, bob, http.MethodGet, spacePath(acme, "/channels?id=design"), nil),
	} {
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

func TestChangingAChannelGoesByRightsAndByTheVersionRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.join(t, ada, acme, dan, "admin")
	town := a.channel(t, bob, acme, "town", nil)
	if got := a.call(t, cy, http.MethodPut, conversationMemberPath(acme, town.Id, cyMember.Id), nil); got.status != http.StatusCreated {
		t.Fatalf("join: status %d", got.status)
	}

	// Without the version, and with a stale or made-up one, nothing changes.
	if got := a.call(t, bob, http.MethodPatch, conversationPath(acme, town.Id), object{"topic": "x"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	for _, stale := range []string{`"99"`, `*`, `W/"1"`, `"0"`} {
		got := a.call(t, bob, http.MethodPatch, conversationPath(acme, town.Id), object{"topic": "x"}, ifMatch(stale))
		if !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
			t.Errorf("If-Match %s: status %d, body %q", stale, got.status, got.body)
		}
	}

	// Any member of the channel sets topic and description.
	changed := into[openapi.Conversation](t, a.patchChannel(t, cy, acme, town, object{"topic": "Daily", "description": "What happens\nin town"}), http.StatusOK)
	if changed.Topic != "Daily" || changed.Description != "What happens\nin town" || changed.Etag == town.Etag {
		t.Fatalf("after setting the topic = %+v", changed)
	}
	if got := a.patchChannel(t, cy, acme, changed, object{"topic": "Daily"}); into[openapi.Conversation](t, got, http.StatusOK).Etag != changed.Etag {
		t.Error("saving what is there already moved the version")
	}
	if n := a.audits(t, acme, "channel.updated"); n != 1 {
		t.Errorf("%d updates in the audit log, want the one that changed something", n)
	}
	// The old version is stale now.
	if got := a.patchChannel(t, bob, acme, town, object{"topic": "Mine"}); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change based on the old version: status %d, body %q", got.status, got.body)
	}
	town = changed

	// Renaming and closing it off are for who created it and for who manages the space; the rest is for
	// the latter alone. The right is checked before the version, and for a value that is there already.
	for name, body := range map[string]object{
		"rename":       {"name": "village"},
		"rename same":  {"name": "town"},
		"make private": {"private": true},
		"archive":      {"archived": true},
		"unarchive":    {"archived": false},
		"make default": {"default": true},
		"undo default": {"default": false},
		"make main":    {"main": true},
		"add everyone": {"default": true, "addExistingMembers": true},
	} {
		for _, etag := range []string{town.Etag, `"99"`} {
			got := a.call(t, cy, http.MethodPatch, conversationPath(acme, town.Id), body, ifMatch(etag))
			if !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("plain member, %s with %s: status %d, body %q", name, etag, got.status, got.body)
			}
		}
	}
	for name, body := range map[string]object{
		"archive": {"archived": true}, "make default": {"default": true}, "make main": {"main": true},
	} {
		if got := a.patchChannel(t, bob, acme, town, body); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("creator, %s: status %d, body %q", name, got.status, got.body)
		}
	}
	renamed := into[openapi.Conversation](t, a.patchChannel(t, bob, acme, town, object{"name": "village"}), http.StatusOK)
	if renamed.Name != "village" {
		t.Fatalf("after renaming = %+v", renamed)
	}
	if got := a.patchChannel(t, dan, acme, renamed, object{"name": "general"}); !got.failed(t, http.StatusConflict, "channel_name_taken") {
		t.Errorf("rename to a name that is taken: status %d, body %q", got.status, got.body)
	}
	// The old name is free again.
	a.channel(t, ada, acme, "town", nil)

	// What a field cannot say is refused before anything else.
	for name, tc := range map[string]struct {
		body object
		want string
	}{
		"make public":                    {object{"private": false}, "private: invalid"},
		"take the rank of main":          {object{"main": false}, "main: invalid"},
		"main but not default":           {object{"main": true, "default": false}, "default: invalid"},
		"add everyone without a default": {object{"addExistingMembers": true}, "addExistingMembers: not_allowed"},
		"add everyone, default undone":   {object{"default": false, "addExistingMembers": true}, "addExistingMembers: not_allowed"},
		"a name in upper case":           {object{"name": "Village"}, "name: invalid"},
	} {
		got := a.patchChannel(t, cy, acme, renamed, tc.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{tc.want}) {
			t.Errorf("%s: status %d, fields %v, want %s", name, got.status, got.fields(t), tc.want)
		}
	}

	// Only somebody who is in a channel closes it off. Whoever is not would lose sight of it with the
	// change, and of a channel nobody is in everybody would, with no way back in.
	if got := a.patchChannel(t, dan, acme, renamed, object{"private": true}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("an admin who is no member closes the channel off: status %d, body %q", got.status, got.body)
	}
	deserted := a.channel(t, bob, acme, "deserted", nil)
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, deserted.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	deserted = a.conversation(t, bob, acme, deserted.Id)
	for _, who := range []*person{ada, bob, dan} {
		if got := a.patchChannel(t, who, acme, deserted, object{"private": true}); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s closes off a channel nobody is in: status %d, body %q", who.name, got.status, got.body)
		}
	}
	if got := a.conversation(t, cy, acme, deserted.Id); got.Kind != openapi.Public || got.MemberCount != 0 {
		t.Errorf("the channel nobody is in = %+v, want it public and there for everybody", got)
	}

	// The creator closes the channel off; it stays what it is from then on.
	private := into[openapi.Conversation](t, a.patchChannel(t, bob, acme, renamed, object{"private": true}), http.StatusOK)
	if private.Kind != openapi.Private || private.MemberCount != 2 {
		t.Fatalf("after closing it off = %+v", private)
	}
	if got := a.call(t, dan, http.MethodGet, conversationPath(acme, private.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an admin who is no member still sees the channel: status %d", got.status)
	}
	if got := a.patchChannel(t, bob, acme, private, object{"private": true}); into[openapi.Conversation](t, got, http.StatusOK).Etag != private.Etag {
		t.Error("closing off a private channel moved the version")
	}
}

func TestArchivedChannelsStayReadableAndTakeNothingNew(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	town := a.channel(t, ada, acme, "town", nil)
	said := a.say(t, ada, acme, town.Id, "before the end")

	archived := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, town, object{"archived": true}), http.StatusOK)
	if archived.ArchivedAt == nil {
		t.Fatalf("after archiving = %+v", archived)
	}
	if got := a.history(t, ada, acme, town.Id, ""); len(got) != 1 {
		t.Errorf("history of the archived channel = %+v", got)
	}
	for name, got := range map[string]answer{
		"say something":    a.call(t, ada, http.MethodPost, conversationPath(acme, town.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "one more"}),
		"edit a message":   a.call(t, ada, http.MethodPatch, conversationPath(acme, town.Id, "/messages/", said.Id.String()), object{"body": "rewritten"}),
		"delete a message": a.call(t, ada, http.MethodDelete, conversationPath(acme, town.Id, "/messages/", said.Id.String()), nil),
		"join":             a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil),
		"set the topic":    a.patchChannel(t, ada, acme, archived, object{"topic": "Late"}),
		"rename":           a.patchChannel(t, ada, acme, archived, object{"name": "ghost-town"}),
		"make default":     a.patchChannel(t, ada, acme, archived, object{"default": true}),
		"make main":        a.patchChannel(t, ada, acme, archived, object{"main": true}),
		"close off":        a.patchChannel(t, ada, acme, archived, object{"private": true}),
		"archive and name": a.patchChannel(t, ada, acme, archived, object{"archived": true, "name": "ghost-town"}),
	} {
		if !got.failed(t, http.StatusConflict, "conversation_archived") {
			t.Errorf("%s in an archived channel: status %d, body %q", name, got.status, got.body)
		}
	}
	// Archiving what is archived changes nothing; the same message sent again is still the one stored.
	if got := a.patchChannel(t, ada, acme, archived, object{"archived": true}); into[openapi.Conversation](t, got, http.StatusOK).Etag != archived.Etag {
		t.Error("archiving twice moved the version")
	}
	again := a.call(t, ada, http.MethodPost, conversationPath(acme, town.Id, "/messages"), object{"clientId": said.ClientId, "body": "before the end"})
	if got := into[openapi.Message](t, again, http.StatusOK); got.Id != said.Id {
		t.Errorf("the message sent before archiving, sent again = %+v", got)
	}
	// The read state is the member's own business and still moves.
	if got := a.call(t, ada, http.MethodPut, conversationPath(acme, town.Id, "/read-state"), object{"lastReadSeq": 0}); got.status != http.StatusOK {
		t.Errorf("mark an archived channel unread: status %d, body %q", got.status, got.body)
	}

	// Bringing it back and changing it can go in one request.
	back := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, archived, object{"archived": false, "topic": "Back"}), http.StatusOK)
	if back.ArchivedAt != nil || back.Topic != "Back" {
		t.Fatalf("after bringing it back = %+v", back)
	}
	a.say(t, ada, acme, town.Id, "and on it goes")
	// It can be deleted while archived.
	if got := a.patchChannel(t, ada, acme, back, object{"archived": true}); got.status != http.StatusOK {
		t.Fatalf("archive again: status %d", got.status)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, town.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("delete an archived channel: status %d, body %q", got.status, got.body)
	}
}

func TestDefaultAndMainChannelsKeepTheirPlace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	general := a.mainChannel(t, ada, acme)
	news := a.channel(t, ada, acme, "news", nil)
	a.say(t, ada, acme, news.Id, "old news")

	// A default channel that is made one later leaves the members where they are, unless asked.
	standard := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, news, object{"default": true}), http.StatusOK)
	if !standard.IsDefault || standard.IsMain || standard.MemberCount != 1 {
		t.Fatalf("after making it a default channel = %+v", standard)
	}
	filled := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, standard, object{"default": true, "addExistingMembers": true}), http.StatusOK)
	if filled.MemberCount != 3 || filled.Etag != standard.Etag {
		t.Fatalf("after adding everybody = %+v; want 3 members, also the deactivated one, and the version unmoved", filled)
	}
	if got := a.conversation(t, bob, acme, news.Id); got.Membership == nil || got.Membership.UnreadCount != 0 {
		t.Errorf("somebody who was added has to catch up: %+v", got.Membership)
	}
	// Nobody asked to be put there, so who did it is on record.
	if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'channel.member_added'
		and target_id = $2 and data ->> 'all' = 'true' and data ->> 'count' = '2'`, acme.Id, news.Id); n != 1 {
		t.Errorf("%d entries in the audit log for adding everybody, want one that says how many", n)
	}

	// While it is a default channel it stays public, in use and there.
	for name, got := range map[string]answer{
		"archive":   a.patchChannel(t, ada, acme, filled, object{"archived": true}),
		"close off": a.patchChannel(t, ada, acme, filled, object{"private": true}),
		"delete":    a.call(t, ada, http.MethodDelete, conversationPath(acme, news.Id), nil),
	} {
		if !got.failed(t, http.StatusConflict, "default_channel") {
			t.Errorf("%s a default channel: status %d, body %q", name, got.status, got.body)
		}
	}
	// A private or archived channel cannot become one.
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	for _, field := range []string{"default", "main"} {
		got := a.patchChannel(t, ada, acme, secret, object{field: true})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{field + ": not_allowed"}) {
			t.Errorf("%s for a private channel: status %d, fields %v", field, got.status, got.fields(t))
		}
	}
	// It can be left, unlike the main channel, which nobody leaves and nobody is taken out of.
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, news.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("leave a default channel: status %d, body %q", got.status, got.body)
	}
	for name, got := range map[string]answer{
		"leave":             a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, general.Id, bobMember.Id), nil),
		"be removed from":   a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, general.Id, bobMember.Id), nil),
		"undo as a default": a.patchChannel(t, ada, acme, general, object{"default": false}),
	} {
		if !got.failed(t, http.StatusConflict, "main_channel") {
			t.Errorf("%s the main channel: status %d, body %q", name, got.status, got.body)
		}
	}

	// Another default channel takes the rank: everybody is in it from then on, and the former main channel
	// stays a default channel that can be left.
	filled = a.conversation(t, ada, acme, news.Id)
	main := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, filled, object{"main": true}), http.StatusOK)
	if !main.IsMain || !main.IsDefault || main.MemberCount != 3 {
		t.Fatalf("the new main channel = %+v", main)
	}
	former := a.conversation(t, ada, acme, general.Id)
	if former.IsMain || !former.IsDefault || former.Etag == general.Etag {
		t.Errorf("the former main channel = %+v", former)
	}
	if n := a.count(t, "select count(*) from conversations where space_id = $1 and is_main", acme.Id); n != 1 {
		t.Errorf("the space has %d main channels", n)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, general.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("leave the former main channel: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, news.Id, bobMember.Id), nil); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("leave the new main channel: status %d, body %q", got.status, got.body)
	}
	// Making it main again is nothing new.
	if got := a.patchChannel(t, ada, acme, main, object{"main": true}); into[openapi.Conversation](t, got, http.StatusOK).Etag != main.Etag {
		t.Error("making the main channel main moved the version")
	}
	// The former one can lose its place among the default channels now, and then go.
	plain := into[openapi.Conversation](t, a.patchChannel(t, ada, acme, former, object{"default": false}), http.StatusOK)
	if plain.IsDefault {
		t.Fatalf("after undoing the default = %+v", plain)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, general.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("delete the former main channel: status %d, body %q", got.status, got.body)
	}
}

func TestDeletingAChannelTakesItAwayAtOnceAndForGoodLater(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	town := a.channel(t, bob, acme, "town", nil)
	a.say(t, bob, acme, town.Id, "soon gone")

	// Not for who created it, and not for a direct conversation.
	if got := a.call(t, bob, http.MethodDelete, conversationPath(acme, town.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("creator deletes the channel: status %d, body %q", got.status, got.body)
	}
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, direct.Id), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("delete a direct conversation: status %d, body %q", got.status, got.body)
	}

	// An admin who is no member deletes a public channel.
	if got := a.call(t, cy, http.MethodDelete, conversationPath(acme, town.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	for name, got := range map[string]answer{
		"read":          a.call(t, bob, http.MethodGet, conversationPath(acme, town.Id), nil),
		"read messages": a.call(t, bob, http.MethodGet, conversationPath(acme, town.Id, "/messages"), nil),
		"say something": a.call(t, bob, http.MethodPost, conversationPath(acme, town.Id, "/messages"), object{"clientId": uuid.NewString(), "body": "hello?"}),
		"delete again":  a.call(t, cy, http.MethodDelete, conversationPath(acme, town.Id), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s a deleted channel: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := channelNames(a.conversations(t, bob, acme)); slices.Contains(got, "town") {
		t.Errorf("the deleted channel is still among bob's conversations: %v", got)
	}
	if got := channelNames(a.browse(t, bob, acme, "")); slices.Contains(got, "town") {
		t.Errorf("the deleted channel is still among the channels to browse: %v", got)
	}
	if n := a.audits(t, acme, "channel.deleted"); n != 1 {
		t.Errorf("%d deletions in the audit log, want 1", n)
	}
	// The name is free at once.
	a.channel(t, ada, acme, "town", nil)

	// A job removes what is left, and running into a channel that is gone is no failure.
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", town.Id); n != 1 {
		t.Fatalf("%d messages of the deleted channel before the job ran, want 1", n)
	}
	a.startWorker(t)
	eventually(t, "the removal of the channel", func() bool {
		return a.count(t, "select count(*) from conversations where id = $1", town.Id) == 0
	})
	for _, table := range []string{"messages", "conversation_members"} {
		if n := a.count(t, "select count(*) from "+table+" where conversation_id = $1", town.Id); n != 0 {
			t.Errorf("%d rows of %s are left of the removed channel", n, table)
		}
	}
}

func TestMembersOfAChannelAreAddedAndRemovedByWhoMay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	danMember := a.join(t, ada, acme, dan, "member")
	globex := a.space(t, eve, "globex")
	town := a.channel(t, bob, acme, "town", nil)
	put := func(who *person, member uuid.UUID) answer {
		return a.call(t, who, http.MethodPut, conversationMemberPath(acme, town.Id, member), nil)
	}
	remove := func(who *person, member uuid.UUID) answer {
		return a.call(t, who, http.MethodDelete, conversationMemberPath(acme, town.Id, member), nil)
	}

	// Members of the channel add others, and so does who manages the space; anybody else only themselves.
	if got := put(cy, danMember.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("somebody outside the channel adds a third: status %d, body %q", got.status, got.body)
	}
	if got := put(bob, cyMember.Id); got.status != http.StatusCreated {
		t.Errorf("a member adds somebody: status %d, body %q", got.status, got.body)
	}
	if got := put(bob, cyMember.Id); got.status != http.StatusOK {
		t.Errorf("adding somebody twice: status %d, body %q", got.status, got.body)
	}
	if got := put(ada, danMember.Id); got.status != http.StatusCreated {
		t.Errorf("the owner, who is no member, adds somebody: status %d, body %q", got.status, got.body)
	}
	// Only who is in the space and not locked out of it.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, danMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	if got := remove(ada, danMember.Id); got.status != http.StatusNoContent {
		t.Fatalf("remove a deactivated member from the channel: status %d, body %q", got.status, got.body)
	}
	for name, member := range map[string]uuid.UUID{
		"a deactivated member":      danMember.Id,
		"a member of another space": globex.Membership.MemberId,
		"nobody":                    uuid.New(),
	} {
		if got := put(bob, member); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("add %s: status %d, body %q", name, got.status, got.body)
		}
	}

	// Taking somebody out is for who manages the space.
	if got := remove(bob, cyMember.Id); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member removes another: status %d, body %q", got.status, got.body)
	}
	if got := remove(ada, cyMember.Id); got.status != http.StatusNoContent {
		t.Errorf("the owner removes a member: status %d, body %q", got.status, got.body)
	}
	if got := remove(ada, cyMember.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing somebody who is not in: status %d, body %q", got.status, got.body)
	}
	if added, removed := a.audits(t, acme, "channel.member_added"), a.audits(t, acme, "channel.member_removed"); added != 2 || removed != 2 {
		t.Errorf("audit log: %d added, %d removed, want 2 and 2", added, removed)
	}
	if got := a.conversation(t, bob, acme, town.Id); got.MemberCount != 1 {
		t.Errorf("the channel counts %d members, want bob alone", got.MemberCount)
	}

	// The list goes by name, in pages.
	for _, member := range []uuid.UUID{cyMember.Id, acme.Membership.MemberId} {
		if got := put(bob, member); got.status != http.StatusCreated {
			t.Fatalf("add: status %d, body %q", got.status, got.body)
		}
	}
	var listed []string
	path := conversationPath(acme, town.Id, "/members?limit=2")
	for range 5 {
		page := into[openapi.ConversationMemberList](t, a.call(t, cy, http.MethodGet, path, nil), http.StatusOK)
		for _, item := range page.Items {
			listed = append(listed, item.Member.Name)
		}
		if page.NextCursor == nil {
			break
		}
		path = conversationPath(acme, town.Id, "/members?limit=2&cursor=", *page.NextCursor)
	}
	if !slices.Equal(listed, []string{"Ada", "Bob", "Cy"}) {
		t.Errorf("members of the channel = %v", listed)
	}
	_ = bobMember
}

func TestAPrivateChannelWithoutMembersIsDeleted(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")

	// The last one leaves the channel.
	lonely := a.channel(t, bob, acme, "lonely", object{"private": true})
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, lonely.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	// The last one leaves the space.
	hideout := a.channel(t, cy, acme, "hideout", object{"private": true})
	if got := a.call(t, cy, http.MethodDelete, memberPath(acme, cyMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave the space: status %d, body %q", got.status, got.body)
	}
	for name, id := range map[string]uuid.UUID{"lonely": lonely.Id, "hideout": hideout.Id} {
		if n := a.count(t, "select count(*) from conversations where id = $1 and deleted_at is not null", id); n != 1 {
			t.Errorf("%s was not deleted when its last member went", name)
		}
	}
	if got := a.jobs(t, "conversation_purge"); len(got) != 2 {
		t.Errorf("jobs to remove the channels: %v, want 2", got)
	}
	// Either way it is on record that the channel went, and through whom.
	for name, tc := range map[string]struct{ channel, actor uuid.UUID }{"lonely": {lonely.Id, bobMember.Id}, "hideout": {hideout.Id, cyMember.Id}} {
		if n := a.count(t, `select count(*) from audit_events where space_id = $1 and action = 'channel.deleted'
			and target_id = $2 and actor_id = $3 and data ->> 'reason' = 'empty'`, acme.Id, tc.channel, tc.actor); n != 1 {
			t.Errorf("%s: %d entries in the audit log for a channel that went with its last member, want 1", name, n)
		}
	}
	// Nobody could have entered them again; their names are free.
	a.channel(t, ada, acme, "lonely", nil)
	a.channel(t, ada, acme, "hideout", nil)

	// A public channel that everybody left stays: anybody can join it again.
	open := a.channel(t, bob, acme, "open", nil)
	if got := a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, open.Id, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d", got.status)
	}
	if got := a.conversation(t, ada, acme, open.Id); got.MemberCount != 0 {
		t.Errorf("empty public channel = %+v", got)
	}
}

func TestDirectConversationsAreOnePerGroupOfPeople(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	globex := a.space(t, eve, "globex")
	adaMember := acme.Membership.MemberId
	open := func(who *person, members ...uuid.UUID) answer {
		return a.call(t, who, http.MethodPost, spacePath(acme, "/direct-conversations"), object{"memberIds": members})
	}

	first := open(ada, bobMember.Id)
	direct := into[openapi.Conversation](t, first, http.StatusCreated)
	if direct.Kind != openapi.Dm || direct.Name != "" || direct.MemberCount != 2 || len(direct.Participants) != 2 || direct.Membership == nil {
		t.Fatalf("direct conversation = %+v", direct)
	}
	if first.header.Get("Location") != conversationPath(acme, direct.Id) {
		t.Errorf("Location = %q", first.header.Get("Location"))
	}
	// Whoever of the two asks, and however often: it is the one conversation.
	for name, got := range map[string]answer{
		"again":          open(ada, bobMember.Id),
		"from the other": open(bob, adaMember),
		"named twice":    open(ada, bobMember.Id, bobMember.Id),
	} {
		if same := into[openapi.Conversation](t, got, http.StatusOK); same.Id != direct.Id {
			t.Errorf("%s: conversation %s, want %s", name, same.Id, direct.Id)
		}
	}
	// Three people are another conversation, in any order.
	group := into[openapi.Conversation](t, open(ada, bobMember.Id, cyMember.Id), http.StatusCreated)
	if group.Kind != openapi.GroupDm || group.Id == direct.Id || group.MemberCount != 3 {
		t.Fatalf("group = %+v", group)
	}
	if same := into[openapi.Conversation](t, open(cy, adaMember, bobMember.Id), http.StatusOK); same.Id != group.Id {
		t.Errorf("the group opened by another of its members is conversation %s, want %s", same.Id, group.Id)
	}
	if n := a.count(t, "select count(*) from conversations where space_id = $1 and kind in ('dm', 'group_dm') and member_count > 1", acme.Id); n != 2 {
		t.Errorf("%d direct conversations, want 2", n)
	}

	for name, tc := range map[string]struct {
		members []uuid.UUID
		want    string
	}{
		"nobody":                      {[]uuid.UUID{}, "memberIds: required"},
		"oneself among others":        {[]uuid.UUID{bobMember.Id, adaMember}, "memberIds: invalid"},
		"somebody of another space":   {[]uuid.UUID{globex.Membership.MemberId}, "memberIds: invalid"},
		"somebody who does not exist": {[]uuid.UUID{bobMember.Id, uuid.New()}, "memberIds: invalid"},
		"eight others": {[]uuid.UUID{
			uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(),
		}, "memberIds: too_long"},
	} {
		got := open(ada, tc.members...)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{tc.want}) {
			t.Errorf("with %s: status %d, body %q, want %s", name, got.status, got.body, tc.want)
		}
	}

	// It is not a channel: nothing about it changes, nobody joins or leaves, and it is not to browse.
	for name, got := range map[string]answer{
		"change":       a.call(t, ada, http.MethodPatch, conversationPath(acme, direct.Id), object{"topic": "Us"}, ifMatch(direct.Etag)),
		"delete":       a.call(t, ada, http.MethodDelete, conversationPath(acme, direct.Id), nil),
		"add somebody": a.call(t, ada, http.MethodPut, conversationMemberPath(acme, direct.Id, cyMember.Id), nil),
		"leave":        a.call(t, bob, http.MethodDelete, conversationMemberPath(acme, direct.Id, bobMember.Id), nil),
		"remove":       a.call(t, ada, http.MethodDelete, conversationMemberPath(acme, direct.Id, bobMember.Id), nil),
	} {
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s a direct conversation: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, cy, http.MethodGet, conversationPath(acme, direct.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a third person reads the direct conversation: status %d", got.status)
	}
	if got := channelNames(a.browse(t, cy, acme, "")); len(got) != 1 {
		t.Errorf("channels to browse = %v, want the main channel alone", got)
	}

	// It works like any conversation otherwise.
	a.say(t, ada, acme, direct.Id, "psst")
	if got := a.conversation(t, bob, acme, direct.Id); got.Membership == nil || got.Membership.UnreadCount != 1 {
		t.Errorf("the direct conversation for the other = %+v", got.Membership)
	}
	// Somebody who is deactivated is not written to for the first time; what there is stays.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, cyMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	if got := open(bob, cyMember.Id); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("open a conversation with a deactivated member: status %d, body %q", got.status, got.body)
	}
	if same := into[openapi.Conversation](t, open(ada, bobMember.Id, cyMember.Id), http.StatusOK); same.Id != group.Id {
		t.Errorf("the group with a deactivated member is conversation %s, want %s", same.Id, group.Id)
	}
}

// Opening the conversation with oneself answers with the one there is, and creates it if it is missing. Who has one and
// that it stays is tested in internal/chat.
func TestOpeningTheConversationWithOneself(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	open := func() answer {
		return a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"), object{"memberIds": []uuid.UUID{acme.Membership.MemberId}})
	}
	own := into[openapi.Conversation](t, open(), http.StatusOK)
	if !isOwnChat(own) {
		t.Errorf("opened %+v", own)
	}
	a.SQL(t, "delete from conversation_members where conversation_id = $1", own.Id)
	a.SQL(t, "delete from conversations where id = $1", own.Id)
	if created := into[openapi.Conversation](t, open(), http.StatusCreated); !isOwnChat(created) || created.Id == own.Id {
		t.Errorf("created %+v", created)
	}
}

// The start of a channel says when it was created (specification 3.16): every route that shows a conversation
// carries the moment, the same one each time, for whoever asks.
func TestEveryConversationSaysWhenItWasCreated(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	since := time.Now().Add(-time.Minute)
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	release := a.channel(t, ada, acme, "release", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	main := a.mainChannel(t, ada, acme)
	until := time.Now().Add(time.Minute)

	created := map[uuid.UUID]time.Time{}
	for _, conversation := range []openapi.Conversation{main, release, secret, direct} {
		if conversation.CreatedAt.Before(since) || conversation.CreatedAt.After(until) {
			t.Errorf("%s %q was created at %v, not between %v and %v", conversation.Kind, conversation.Name, conversation.CreatedAt, since, until)
		}
		created[conversation.Id] = conversation.CreatedAt
	}
	shows := func(route string, want int, conversations ...openapi.Conversation) {
		t.Helper()
		if len(conversations) != want {
			t.Errorf("%s shows %d conversations, want %d", route, len(conversations), want)
		}
		for _, conversation := range conversations {
			at, known := created[conversation.Id]
			if !known || !conversation.CreatedAt.Equal(at) {
				t.Errorf("%s: %s %q created at %v, want %v", route, conversation.Kind, conversation.Name, conversation.CreatedAt, at)
			}
		}
	}

	shows("listConversations", 4, a.conversations(t, ada, acme)...)
	for id := range created {
		shows("getConversation", 1, a.conversation(t, ada, acme, id))
	}
	// Bob does not belong to the new public channel: it shows the moment to him all the same.
	shows("listChannels", 2, a.browse(t, bob, acme, "")...)
	shows("getConversation outside", 1, a.conversation(t, bob, acme, release.Id))
	bootstrap := into[openapi.Bootstrap](t, a.call(t, ada, http.MethodGet, "/api/v1/bootstrap?spaceId="+acme.Id.String(), nil), http.StatusOK)
	if bootstrap.Conversations == nil {
		t.Fatal("the bootstrap holds no conversations of the space")
	}
	shows("bootstrap", 4, slices.DeleteFunc(bootstrap.Conversations.Items, isOwnChat)...)
	shows("updateChannel", 1, into[openapi.Conversation](t, a.patchChannel(t, ada, acme, release, object{"topic": "Next"}), http.StatusOK))
}

// Whoever is removed from a space is taken out of its channels, and may be writing in one of them in the
// same moment. Both need the channel and the member. Taken in different orders, the two wait for each
// other until the database ends one of them, and that one fails for no reason of its own.
func TestWritingAndBeingRemovedAtTheSameTimeDoNotWaitForEachOther(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	town := a.channel(t, ada, acme, "town", nil)

	for round := range 12 {
		bobMember := a.join(t, ada, acme, bob, "member")
		if got := a.call(t, bob, http.MethodPut, conversationMemberPath(acme, town.Id, bobMember.Id), nil); got.status != http.StatusCreated {
			t.Fatalf("round %d: join: status %d, body %q", round, got.status, got.body)
		}
		answers := make(chan answer, 64)
		var wg sync.WaitGroup
		for _, channel := range []uuid.UUID{general.Id, town.Id} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for range 8 {
					answers <- a.post(t, bob, acme, channel, uuid.NewString(), "still here")
				}
			}()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Duration(round) * time.Millisecond)
			answers <- a.call(t, ada, http.MethodDelete, memberPath(acme, bobMember.Id), nil)
		}()
		wg.Wait()
		close(answers)
		for got := range answers {
			// Sent before the removal, or refused after it: both are answers. A failure of the server is none.
			if got.status >= http.StatusInternalServerError {
				t.Fatalf("round %d: status %d, body %q", round, got.status, got.body)
			}
		}
		if n := a.count(t, "select count(*) from conversation_members where space_id = $1 and member_id = $2 and conversation_id = any($3)",
			acme.Id, bobMember.Id, []uuid.UUID{general.Id, town.Id}); n != 0 {
			t.Fatalf("round %d: after the removal bob is still in %d channels", round, n)
		}
	}
}
