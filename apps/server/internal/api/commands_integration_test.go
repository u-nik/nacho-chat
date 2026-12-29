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

// run sends what who typed after a slash in a conversation.
func (a *app) run(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string, extra ...object) answer {
	t.Helper()
	body := object{"clientId": uuid.NewString(), "text": text}
	for _, more := range extra {
		for key, value := range more {
			body[key] = value
		}
	}
	return a.call(t, who, http.MethodPost, conversationPath(space, conversation, "/commands"), body)
}

// ran is run for a command that is expected to work.
func (a *app) ran(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, text string, extra ...object) openapi.CommandResult {
	t.Helper()
	return into[openapi.CommandResult](t, a.run(t, who, space, conversation, text, extra...), http.StatusOK)
}

func channelRef(conversation uuid.UUID) string {
	return "<#" + conversation.String() + ">"
}

func TestCommandsAreListedInTheLanguageOfWhoAsks(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")

	english := into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK)
	var listed []string
	for _, command := range english.Items {
		listed = append(listed, command.Name)
		if command.Usage == "" || !strings.HasPrefix(command.Usage, "/"+command.Name) || command.Description == "" {
			t.Errorf("command %+v does not say how it is called and what it does", command)
		}
	}
	want := []string{"me", "shrug", "dm", "join", "leave", "invite", "remove", "topic", "rename", "archive", "mute", "unmute", "search", "who", "away", "active", "status", "pause", "resume", "help"}
	if !slices.Equal(listed, want) {
		t.Errorf("commands = %v, want %v", listed, want)
	}
	// A client puts ids in place of names only where the command reads them: a topic is stored as typed.
	var mentions []string
	for _, command := range english.Items {
		if command.Mentions {
			mentions = append(mentions, command.Name)
		}
	}
	if want := []string{"me", "shrug", "dm", "join", "invite", "remove"}; !slices.Equal(mentions, want) {
		t.Errorf("commands whose arguments carry ids = %v, want %v", mentions, want)
	}

	// The browser decides until the account has chosen a language of its own.
	german := map[string]string{"Accept-Language": "de-DE,de;q=0.9,en;q=0.5"}
	inGerman := into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil, german), http.StatusOK)
	if got := inGerman.Items[2]; got.Usage != "/dm @mitglied [Text]" || got.Description == english.Items[2].Description {
		t.Errorf("for a German browser the command reads %+v", got)
	}
	account := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"locale": "en"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("choose a language: status %d", got.status)
	}
	chosen := into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil, german), http.StatusOK)
	if got := chosen.Items[2]; got.Usage != "/dm @member [text]" {
		t.Errorf("with English chosen the command reads %+v", got)
	}

	// While a release with a further language is rolled out, a pod of this one reads it from an account: the browser decides,
	// and the profile keeps what was chosen.
	a.sql(t, "update accounts set locale = 'tlh' where email = $1", ada.email)
	foreign := into[openapi.CommandList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/commands"), nil, german), http.StatusOK)
	if got := foreign.Items[2]; got.Usage != "/dm @mitglied [Text]" {
		t.Errorf("with a language nobody here knows the command reads %+v", got)
	}
	kept := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	renamed := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"name": "Countess"}, ifMatch(kept.Etag)), http.StatusOK)
	if kept.Locale != "tlh" || renamed.Locale != "tlh" {
		t.Errorf("the profile names %q and, after another name, %q, want tlh", kept.Locale, renamed.Locale)
	}

	if got := a.call(t, eve, http.MethodGet, spacePath(acme, "/commands"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("commands for an outsider: status %d, body %q", got.status, got.body)
	}
}

func TestACommandIsNeverStoredAsAMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})

	if got := a.run(t, ada, acme, general.Id, "/dance all night"); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("unknown command: status %d, body %q", got.status, got.body)
	}
	// Two slashes are how the input writes a text that starts with one; sent as a command, it is none.
	for _, later := range []string{"//hello", "/me\u00e9 waves"} {
		if got := a.run(t, ada, acme, general.Id, later); !got.failed(t, http.StatusBadRequest, "unknown_command") {
			t.Errorf("%s: status %d, body %q", later, got.status, got.body)
		}
	}
	// One more than a direct conversation holds next to oneself.
	var tooMany string
	for range 8 {
		tooMany += mention(uuid.New()) + " "
	}
	for text, want := range map[string]string{
		"/":             "text: invalid",
		"hello":         "text: invalid",
		"/me":           "text: required",
		"/join":         "text: required",
		"/rename":       "text: required",
		"/rename No!":   "text: invalid",
		"/invite":       "text: required",
		"/invite Bob":   "text: invalid",
		"/invite @Bob":  "text: invalid",
		"/dm":           "text: required",
		"/dm Bob hello": "text: invalid",
		// What the action behind a command refuses about its members is wrong with the text as well.
		"/dm " + mention(uuid.New()): "text: invalid",
		"/dm " + tooMany:             "text: too_long",
		"/invite " + mention(uuid.New()) + " " + mention(uuid.New()): "text: invalid",
		// A command that takes nothing does not pass over what follows it.
		"/leave later":                       "text: invalid",
		"/archive not yet":                   "text: invalid",
		"/mute for an hour":                  "text: invalid",
		"/unmute now":                        "text: invalid",
		"/away for an hour":                  "text: invalid",
		"/active again":                      "text: invalid",
		"/who is here":                       "text: invalid",
		"/help me":                           "text: invalid",
		"/topic " + strings.Repeat("x", 251): "text: too_long",
		// What the search refuses about a query is wrong with the text of /search as well.
		"/search":                             "text: required",
		"/search " + strings.Repeat("x", 201): "text: too_long",
		"/me " + strings.Repeat("x", 10001):   "text: too_long",
	} {
		got := a.run(t, ada, acme, general.Id, text)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("%.20q: status %d, body %.200q, want %s", text, got.status, got.body, want)
		}
	}
	if got := a.call(t, ada, http.MethodPost, conversationPath(acme, general.Id, "/commands"), object{"text": "/me waves"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a command without the id of the client: status %d, body %q", got.status, got.body)
	}
	// /search runs nothing: it names what the client opens the search with, as the search would take it.
	if got := a.ran(t, ada, acme, general.Id, "/search   the plan  "); got.Command != "search" || got.Search == nil || *got.Search != "the plan" || got.Message != nil {
		t.Errorf("/search = %+v", got)
	}
	// What nobody sees, copied along with the words, is left out as by the search.
	if got := a.ran(t, ada, acme, general.Id, "/search the\u00ad plan\u200e"); got.Search == nil || *got.Search != "the plan" {
		t.Errorf("/search with characters nobody sees = %+v", got)
	}
	// The name of a command is read without regard to case and ends at the first white space.
	if got := a.ran(t, ada, acme, general.Id, "/ME\twaves"); got.Command != "me" || got.Message == nil || got.Message.Body != "waves" {
		t.Errorf("/ME = %+v", got)
	}
	if got := bodies(a.history(t, ada, acme, general.Id, "")); !slices.Equal(got, []string{"waves"}) {
		t.Errorf("history after the refused commands = %v", got)
	}

	// Who cannot see the conversation learns nothing, not even that a command does not exist.
	for name, who := range map[string]*person{"a member outside the private channel": bob, "an outsider": eve} {
		for _, text := range []string{"/help", "/dance"} {
			if got := a.run(t, who, acme, secret.Id, text); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s runs %s: status %d, body %q", name, text, got.status, got.body)
			}
		}
	}
}

func TestCommandsThatSendAMessage(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)

	clientID := uuid.NewString()
	first := a.ran(t, ada, acme, general.Id, "/me is thinking", object{"clientId": clientID})
	if got := first.Message; got == nil || got.Kind != openapi.Action || got.Body != "is thinking" || got.Seq != 1 || got.Author.Name != "Ada" {
		t.Fatalf("/me = %+v", first.Message)
	}
	if first.Reply != nil || first.ConversationId != nil || first.Left != nil {
		t.Errorf("/me has more than a message: %+v", first)
	}
	// The same command again is the message there is.
	again := a.ran(t, ada, acme, general.Id, "/me is thinking", object{"clientId": clientID})
	if again.Message == nil || again.Message.Id != first.Message.Id {
		t.Errorf("the command sent twice stored %v and %v", first.Message, again.Message)
	}
	// The text of the message is checked like any other.
	mentioned := a.ran(t, ada, acme, general.Id, "/me greets "+mention(bobMember.Id))
	if got := refNames(mentioned.Message.Mentions); !slices.Equal(got, []string{"Bob"}) {
		t.Errorf("/me mentions %v", got)
	}
	switched := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayMentionChannel": false}}, ifMatch(acme.Etag))
	if switched.status != http.StatusOK {
		t.Fatalf("switch off @channel for members: status %d, body %q", switched.status, switched.body)
	}
	if got := a.run(t, bob, acme, general.Id, "/me calls <@channel>"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member without the right calls everybody through /me: status %d, body %q", got.status, got.body)
	}

	shrug := a.ran(t, bob, acme, general.Id, "/shrug no idea")
	if got := shrug.Message; got == nil || got.Kind != openapi.Text || got.Body != `no idea ¯\\\_(ツ)\_/¯` {
		t.Errorf("/shrug = %+v", shrug.Message)
	}
	if got := a.ran(t, bob, acme, general.Id, "/shrug").Message; got == nil || got.Body != `¯\\\_(ツ)\_/¯` {
		t.Errorf("/shrug alone = %+v", got)
	}

	// In the input of a thread the message is an answer there.
	inThread := a.ran(t, bob, acme, general.Id, "/me agrees", object{"threadRootId": first.Message.Id})
	if got := inThread.Message; got == nil || got.ThreadRootId == nil || *got.ThreadRootId != first.Message.Id || got.Kind != openapi.Action || got.Seq != 1 {
		t.Errorf("/me in a thread = %+v", inThread.Message)
	}
	if got := bodies(a.replies(t, ada, acme, general.Id, first.Message.Id, "")); !slices.Equal(got, []string{"agrees"}) {
		t.Errorf("answers = %v", got)
	}

	// /dm opens the conversation and, with a text, says something there.
	opened := a.ran(t, ada, acme, general.Id, "/dm "+mention(bobMember.Id))
	if opened.ConversationId == nil || opened.Message != nil {
		t.Fatalf("/dm without text = %+v", opened)
	}
	direct := a.conversation(t, ada, acme, *opened.ConversationId)
	if direct.Kind != openapi.Dm || !slices.Equal(refNames(direct.Participants), []string{"Ada", "Bob"}) {
		t.Errorf("/dm opened %+v", direct)
	}
	said := a.ran(t, ada, acme, general.Id, "/dm "+mention(bobMember.Id)+"  got a minute?")
	if said.ConversationId == nil || *said.ConversationId != direct.Id || said.Message == nil || said.Message.ConversationId != direct.Id || said.Message.Body != "got a minute?" {
		t.Errorf("/dm with text = %+v", said)
	}
	if got := bodies(a.history(t, bob, acme, direct.Id, "")); !slices.Equal(got, []string{"got a minute?"}) {
		t.Errorf("the direct conversation reads %v", got)
	}
	// With oneself it is the chat every person has from the start.
	own := a.ran(t, ada, acme, general.Id, "/dm "+mention(acme.Membership.MemberId)+" buy cheese")
	if own.ConversationId == nil || own.Message == nil || own.Message.Body != "buy cheese" {
		t.Fatalf("/dm with oneself = %+v", own)
	}
	if got := a.conversation(t, ada, acme, *own.ConversationId); !isOwnChat(got) {
		t.Errorf("/dm with oneself opened %+v", got)
	}
	// Nothing of this is said in an archived channel.
	a.ran(t, ada, acme, a.channel(t, ada, acme, "old", nil).Id, "/archive")
	old := a.conversations(t, ada, acme)
	for _, conversation := range old {
		if conversation.Name == "old" {
			if got := a.run(t, ada, acme, conversation.Id, "/me is late"); !got.failed(t, http.StatusConflict, "conversation_archived") {
				t.Errorf("/me in an archived channel: status %d, body %q", got.status, got.body)
			}
		}
	}
}

func TestCommandsOnChannelsGoByTheRightsOfTheirRoutes(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	general := a.mainChannel(t, ada, acme)
	dev := a.channel(t, ada, acme, "dev", nil)
	secret := a.channel(t, ada, acme, "secret", object{"private": true})

	// Joining: by reference or by name, a private channel only for who is in it already.
	joined := a.ran(t, bob, acme, general.Id, "/join "+channelRef(dev.Id))
	if joined.ConversationId == nil || *joined.ConversationId != dev.Id {
		t.Fatalf("/join = %+v", joined)
	}
	if got := a.conversation(t, bob, acme, dev.Id); got.Membership == nil {
		t.Error("bob is not in the channel he joined")
	}
	for _, text := range []string{"/join #dev", "/join DEV", "/join  dev "} {
		if got := a.ran(t, cy, acme, general.Id, text); got.ConversationId == nil || *got.ConversationId != dev.Id {
			t.Errorf("%q = %+v", text, got)
		}
	}
	for _, text := range []string{"/join #secret", "/join " + channelRef(secret.Id), "/join #nowhere", "/join " + channelRef(uuid.New()), "/join no such channel"} {
		if got := a.run(t, bob, acme, general.Id, text); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%q: status %d, body %q", text, got.status, got.body)
		}
	}

	// Topic and name: for who may change the channel.
	if got := a.run(t, bob, acme, dev.Id, "/rename lunch"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member renames a channel of somebody else: status %d, body %q", got.status, got.body)
	}
	a.ran(t, ada, acme, dev.Id, "/topic Builds and releases")
	if got := a.conversation(t, ada, acme, dev.Id); got.Topic != "Builds and releases" {
		t.Errorf("topic = %q", got.Topic)
	}
	a.ran(t, ada, acme, dev.Id, "/topic")
	if got := a.conversation(t, ada, acme, dev.Id); got.Topic != "" {
		t.Errorf("topic after /topic alone = %q", got.Topic)
	}
	a.ran(t, ada, acme, dev.Id, "/rename #engineering")
	if got := a.conversation(t, ada, acme, dev.Id); got.Name != "engineering" {
		t.Errorf("name = %q", got.Name)
	}
	if got := a.run(t, ada, acme, dev.Id, "/rename secret"); !got.failed(t, http.StatusConflict, "channel_name_taken") {
		t.Errorf("rename to a taken name: status %d, body %q", got.status, got.body)
	}

	// Members: added and removed by who may, one with each command.
	if got := a.run(t, bob, acme, secret.Id, "/invite "+mention(cyMember.Id)); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("inviting into a channel one cannot see: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, ada, acme, secret.Id, "/invite "+mention(bobMember.Id)+" "+mention(cyMember.Id)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("inviting two at once: status %d, body %q", got.status, got.body)
	}
	if got := a.conversation(t, ada, acme, secret.Id); got.MemberCount != 1 {
		t.Errorf("the private channel has %d members after a refused command, want none added", got.MemberCount)
	}
	a.ran(t, ada, acme, secret.Id, "/invite "+mention(bobMember.Id))
	a.ran(t, ada, acme, secret.Id, "/invite "+mention(cyMember.Id))
	if got := a.conversation(t, ada, acme, secret.Id); got.MemberCount != 3 {
		t.Errorf("the private channel has %d members after inviting two", got.MemberCount)
	}
	if got := a.run(t, bob, acme, secret.Id, "/remove "+mention(cyMember.Id)); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member removes another: status %d, body %q", got.status, got.body)
	}
	if got := a.ran(t, ada, acme, secret.Id, "/remove "+mention(cyMember.Id)); got.Left != nil {
		t.Errorf("removing somebody else = %+v", got)
	}
	if got := a.run(t, cy, acme, secret.Id, "/who"); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("who was removed still runs commands there: status %d", got.status)
	}

	// /who answers only to who asked, with the members as mentions.
	who := a.ran(t, bob, acme, secret.Id, "/who")
	if who.Reply == nil || who.Message != nil {
		t.Fatalf("/who = %+v", who)
	}
	if got := refNames(who.Reply.Mentions); !slices.Equal(got, []string{"Ada", "Bob"}) {
		t.Errorf("/who names %v", got)
	}
	for _, member := range who.Reply.Mentions {
		if !strings.Contains(who.Reply.Body, mention(member.Id)) {
			t.Errorf("/who does not mention %s in %q", member.Name, who.Reply.Body)
		}
	}
	help := a.ran(t, bob, acme, secret.Id, "/help")
	if help.Reply == nil || !strings.Contains(help.Reply.Body, "`/topic [text]`") || !strings.Contains(help.Reply.Body, "`/help`") {
		t.Errorf("/help = %+v", help.Reply)
	}
	if got := bodies(a.history(t, ada, acme, secret.Id, "")); len(got) != 0 {
		t.Errorf("answers to commands were stored: %v", got)
	}

	// Leaving: not the main channel.
	if got := a.ran(t, bob, acme, secret.Id, "/leave"); got.Left == nil || !*got.Left {
		t.Errorf("/leave = %+v", got)
	}
	if got := a.call(t, bob, http.MethodGet, conversationPath(acme, secret.Id), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the private channel after leaving it: status %d", got.status)
	}
	if got := a.run(t, bob, acme, general.Id, "/leave"); !got.failed(t, http.StatusConflict, "main_channel") {
		t.Errorf("leaving the main channel: status %d, body %q", got.status, got.body)
	}

	// Archiving: who may, and not a default channel.
	if got := a.run(t, bob, acme, dev.Id, "/archive"); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member archives: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, ada, acme, general.Id, "/archive"); !got.failed(t, http.StatusConflict, "default_channel") {
		t.Errorf("archiving the main channel: status %d, body %q", got.status, got.body)
	}
	a.ran(t, ada, acme, dev.Id, "/archive")
	if got := a.conversation(t, ada, acme, dev.Id); got.ArchivedAt == nil {
		t.Error("the channel is not archived")
	}
}

func TestACommandTakesTheInputWithIdsOrAsTypedByWhatItReads(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	dev := a.channel(t, ada, acme, "dev", nil)
	typed := func(text string) object { return object{"plainText": text} }

	// A topic stays as it was typed: the names chosen in the input are no identifiers there.
	a.ran(t, ada, acme, dev.Id, "/topic Ask "+mention(bobMember.Id)+" in "+channelRef(general.Id), typed("/topic Ask @Bob in #general"))
	if got := a.conversation(t, ada, acme, dev.Id); got.Topic != "Ask @Bob in #general" {
		t.Errorf("topic = %q", got.Topic)
	}
	a.ran(t, ada, acme, dev.Id, "/topic", typed("/topic"))
	if got := a.conversation(t, ada, acme, dev.Id); got.Topic != "" {
		t.Errorf("topic after /topic alone = %q", got.Topic)
	}
	a.ran(t, ada, acme, dev.Id, "/RENAME "+channelRef(general.Id), typed("/RENAME #engineering"))
	if got := a.conversation(t, ada, acme, dev.Id); got.Name != "engineering" {
		t.Errorf("name = %q", got.Name)
	}
	if got := a.ran(t, ada, acme, dev.Id, "/search "+mention(bobMember.Id)+" plans", typed("/search @Bob plans")); got.Search == nil || *got.Search != "@Bob plans" {
		t.Errorf("/search = %+v", got)
	}

	// A command whose arguments name members and channels reads the identifiers.
	said := a.ran(t, ada, acme, general.Id, "/me greets "+mention(bobMember.Id), typed("/me greets @Bob"))
	if said.Message == nil || said.Message.Body != "greets "+mention(bobMember.Id) || !slices.Equal(refNames(said.Message.Mentions), []string{"Bob"}) {
		t.Errorf("/me = %+v", said.Message)
	}
	// As typed, the channel would be one that does not exist.
	if got := a.ran(t, bob, acme, general.Id, "/join "+channelRef(dev.Id), typed("/join #nowhere")); got.ConversationId == nil || *got.ConversationId != dev.Id {
		t.Errorf("/join = %+v", got)
	}
	opened := a.ran(t, ada, acme, general.Id, "/dm "+mention(bobMember.Id)+" hi", typed("/dm @Bob hi"))
	if opened.ConversationId == nil || opened.Message == nil || opened.Message.Body != "hi" {
		t.Errorf("/dm = %+v", opened)
	}
	// It leaves the input as typed aside, even one that would be too long: names are longer than their ids.
	for _, plain := range []string{"/me " + strings.Repeat("x", 10101), "/topic waves", "me"} {
		if got := a.ran(t, ada, acme, general.Id, "/me waves", typed(plain)); got.Message == nil || got.Message.Body != "waves" {
			t.Errorf("/me with %.20q as typed = %+v", plain, got.Message)
		}
	}
	// One that takes nothing still takes nothing; wrong arguments are always a mistake in the text.
	if got := a.run(t, ada, acme, general.Id, "/who", typed("/who is here")); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"text: invalid"}) {
		t.Errorf("/who with text only as typed: status %d, body %q", got.status, got.body)
	}
	if got := a.run(t, ada, acme, general.Id, "/who is here", typed("/who")); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"text: invalid"}) {
		t.Errorf("/who with text only in the text: status %d, body %q", got.status, got.body)
	}

	// What the input as typed brings is checked like the text, and names the same command.
	for plain, want := range map[string]string{
		"":                                     "plainText: invalid",
		"topic Lunch":                          "plainText: invalid",
		"/":                                    "plainText: invalid",
		"/topic \x00":                          "plainText: invalid",
		"/rename lunch":                        "plainText: invalid",
		"/topic " + strings.Repeat("x", 10101): "plainText: too_long",
	} {
		got := a.run(t, ada, acme, dev.Id, "/topic Lunch", typed(plain))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("%.20q as typed: status %d, body %.200q, want %s", plain, got.status, got.body, want)
		}
	}
	if got := a.conversation(t, ada, acme, dev.Id); got.Topic != "" {
		t.Errorf("a refused command set the topic to %q", got.Topic)
	}
	// A command that does not exist stays one, whatever the input as typed says.
	if got := a.run(t, ada, acme, dev.Id, "/dance", typed("/topic dance")); !got.failed(t, http.StatusBadRequest, "unknown_command") {
		t.Errorf("unknown command with a known one as typed: status %d, body %q", got.status, got.body)
	}
	// Who cannot see the conversation learns nothing from either field.
	eve := a.person(t, "eve")
	if got := a.run(t, eve, acme, dev.Id, "/topic x", typed("/topic x")); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("an outsider: status %d, body %q", got.status, got.body)
	}
}

func TestAwayIsWhatSomebodySaysAboutThemselves(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	own := func(who *person) openapi.SpaceMembership {
		t.Helper()
		return into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(acme), nil), http.StatusOK).Membership
	}
	if own(bob).Away {
		t.Fatal("a new member is away")
	}
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)

	a.ran(t, bob, acme, general.Id, "/away")
	if !own(bob).Away || own(ada).Away {
		t.Error("/away did not set bob away, or set somebody else away")
	}
	for _, space := range a.spaces(t, bob) {
		if space.Id == acme.Id && !space.Membership.Away {
			t.Error("the list of spaces does not show bob as away")
		}
	}
	// The own tabs load their spaces again; nobody else hears an event about it.
	bobTab.hears(t, "memberships.changed")
	bobPhone.hears(t, "memberships.changed")
	// Saying it again is no news.
	a.ran(t, bob, acme, general.Id, "/away")
	l.quiet(t, adaTab, bobTab, bobPhone)

	back := a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember.Id), object{"away": false})
	if back.status != http.StatusOK || own(bob).Away {
		t.Errorf("coming back: status %d, away %v", back.status, own(bob).Away)
	}
	bobTab.hears(t, "memberships.changed")
	bobPhone.hears(t, "memberships.changed")
	a.ran(t, bob, acme, general.Id, "/active")
	l.quiet(t, adaTab, bobTab, bobPhone)

	// Nobody sets somebody else away, whatever their role.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"away": true}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("an owner sets a member away: status %d, body %q", got.status, got.body)
	}
	if own(bob).Away {
		t.Error("bob is away because somebody else said so")
	}
}
