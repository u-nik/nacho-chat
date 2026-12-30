//go:build integration

package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"image/color"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// world is a space with everything an operation can be aimed at.
type world struct {
	space      openapi.Space
	owner      *person
	member     uuid.UUID
	invitation uuid.UUID
	token      string
	// channel is the main channel of the space, with both members in it, message something said there.
	channel openapi.Conversation
	message uuid.UUID
	// file was sent in the channel.
	file uuid.UUID
	// scheduled is a message the owner scheduled in the channel. They have begun another one there, and one in the
	// thread of message.
	scheduled uuid.UUID
	// pushEndpoint is an address at a push service the server calls.
	pushEndpoint string
	// picture is an image the space takes as its icon. The space has one, and so has the member, as the
	// avatar of their account and as their own picture in the space.
	picture []byte
	// bot is a bot of the space with a picture, in the main channel; botToken one of its tokens, with
	// every scope, and botSecret what a script presents of it.
	bot       openapi.Bot
	botToken  uuid.UUID
	botSecret string
	// webhook posts in the main channel as the bot.
	webhook uuid.UUID
	// command is a custom command of the space that answers as the bot.
	command openapi.CustomCommand
	// group has the member in it.
	group openapi.Group
	// role is a role the space made for itself, which nobody has.
	role openapi.SpaceRole
	// channelGroup is a channel group of the member with the main channel in it.
	channelGroup uuid.UUID
	// subscription tells the bot what happens, at receiver; delivery is a call it made.
	subscription openapi.EventSubscription
	receiver     *eventReceiver
	delivery     uuid.UUID
	// workflow is published and switched on in the main channel, acting as the bot; run is a run of it that the
	// owner started and no worker has executed.
	workflow openapi.Workflow
	run      uuid.UUID
	// emoji is an emoji of the space that the owner added.
	emoji uuid.UUID
	// call runs in the main channel, started by the owner.
	call uuid.UUID
	// saved is the message, which the owner saved for later.
	saved openapi.SavedMessage
	// domain is a domain of the space that is proven; nobody here has an address under it.
	domain uuid.UUID
	// keywords are the words the owner listens for.
	keywords openapi.KeywordList
	// link is a link of the channel that the owner added.
	link openapi.ConversationLink
	// imported is an import of the space whose archive has not arrived yet.
	imported uuid.UUID
}

func (a *app) world(t *testing.T) world {
	t.Helper()
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	invitation := a.invite(t, ada, acme, "invited@example.com")
	_, token := a.link(t, ada, acme, nil)
	channel := a.mainChannel(t, ada, acme)
	message := a.say(t, ada, acme, channel.Id, "hello")
	file := a.upload(t, ada, acme, channel.Id, "notes.txt", []byte("for everybody here"))
	a.sayWith(t, ada, acme, channel.Id, "see the notes", file.Id)
	scheduled := a.schedule(t, ada, acme, channel.Id, object{"body": "later"})
	a.begin(t, ada, acme, channel.Id, "begun")
	a.beginReply(t, ada, acme, channel.Id, message.Id, "begun below")
	savedMessage := a.saves(t, ada, acme, message.Id, object{})
	channel = a.conversation(t, ada, acme, channel.Id)
	picture := asPNG(t, plain(32, 32, color.NRGBA{R: 200, A: 255}))
	a.setPicture(t, mia, "/api/v1/account/avatar", picture)
	into[openapi.Member](t, a.setPicture(t, mia, memberPath(acme, member.Id)+"/avatar", picture), http.StatusOK)
	into[openapi.Member](t, a.call(t, mia, http.MethodPut, spacePath(acme, "/members/me/status"), object{"text": "Mia is on vacation"}), http.StatusOK)
	current := into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), picture), http.StatusOK)
	group := a.group(t, ada, acme, "crew", nil)
	a.addToGroup(t, ada, acme, group.Id, member.Id)
	role := a.newRole(t, ada, acme, "Moderator", openapi.MessagesModerate)
	bot := a.bot(t, ada, acme, "Deploy")
	bot = into[openapi.Bot](t, a.setPicture(t, ada, botPath(acme, bot.Id, "/picture"), picture), http.StatusOK)
	a.addTo(t, ada, acme, channel.Id, bot.Id)
	botToken := a.token(t, ada, acme, bot.Id, allScopes...)
	webhook := a.webhook(t, ada, acme, channel.Id, object{"botId": bot.Id})
	channelGroup := a.channelGroup(t, mia, acme, member.Id, object{"name": "Mine", "conversationId": channel.Id})
	command := a.customCommand(t, ada, acme, object{"name": "deploy", "url": "https://hooks.example.com/deploy", "botId": bot.Id})
	receiver := a.eventReceiver(t)
	subscription := a.subscribe(t, ada, acme, bot.Id, object{"url": receiver.url, "eventTypes": []string{"message.created"}})
	delivery := into[openapi.EventDelivery](t, a.call(t, ada, http.MethodPost, subscriptionPath(acme, bot.Id, subscription.Subscription.Id, "/deliveries"), nil), http.StatusCreated)
	workflow := a.running(t, ada, acme, channel.Id, "Standup", object{"botId": bot.Id})
	run := a.start(t, ada, acme, channel.Id, workflow.Id)
	emoji := a.customEmoji(t, ada, acme, "party", moving())
	call := a.startCall(t, ada, acme, channel.Id)
	domain := a.provenDomain(t, ada, acme, "acme.example")
	link := a.addLink(t, ada, acme, channel.Id, object{"title": "Plan", "url": "https://plan.example.com"})
	imported := a.archive(t, ada, acme, 1000).Import
	channel = a.conversation(t, ada, acme, channel.Id)
	return world{
		space: current, owner: ada, member: member.Id, invitation: invitation.Id, token: token,
		channel: channel, message: message.Id, file: file.Id, scheduled: scheduled.Id, pushEndpoint: a.pushes.Endpoint("planted"),
		picture: picture, group: group, bot: bot, botToken: botToken.Token.Id, botSecret: botToken.Secret,
		webhook: webhook.Webhook.Id, channelGroup: channelGroup.Id, command: command.Command,
		subscription: subscription.Subscription, receiver: receiver, delivery: delivery.Id,
		workflow: workflow, run: run.Id, emoji: emoji.Id, call: call.Id, saved: savedMessage, link: link, domain: domain.Id,
		keywords: a.listen(t, ada, acme, "invoice"),
		imported: imported.Id, role: role,
	}
}

// passkeyAnswer has the parts of an answer of an authenticator, for making a passkey and for using one.
var passkeyAnswer = object{"id": "AA", "clientDataJSON": "e30", "attestationObject": "oA", "authenticatorData": "AA", "signature": "AA"}

// bodies are requests the owner of the space could send with success, one for every operation of the
// description that takes a body. Whoever is refused is refused for who they are, not for what they sent.
func (w world) bodies() map[string]struct {
	body   object
	header map[string]string
	// picture is a body that is no JSON: the image an upload of a picture carries.
	picture []byte
} {
	type request = struct {
		body    object
		header  map[string]string
		picture []byte
	}
	return map[string]request{
		"updateAccount": {body: object{"name": "Somebody"}, header: ifMatch(`"1"`)},
		// The sign-in, before a session.
		"createRegistration":         {body: object{"email": "nobody@example.com", "captcha": ""}},
		"createSignIn":               {body: object{"email": "nobody@example.com", "password": "not a password"}},
		"createSignInCode":           {body: object{"code": "123456"}},
		"createSignInPasskey":        {body: object{"challengeToken": "not a challenge", "credential": passkeyAnswer}},
		"createPasswordReset":        {body: object{"email": "nobody@example.com"}},
		"createPassword":             {body: object{"token": "not a link", "password": "not a password"}},
		"createEmailConfirmation":    {body: object{"token": "not a link"}},
		"createIdentityLookup":       {body: object{"token": "not a link"}},
		"createIdentityRejection":    {body: object{"token": "not a link"}},
		"createIdentityConfirmation": {body: object{"token": "not a link"}},
		"createClientError":          {body: object{"build": "dev", "kind": "uncaught", "name": "TypeError", "stack": []string{}}},
		"createIdentityLink":         {body: object{"provider": "company", "password": "not a password"}},
		"deleteAccountIdentity":      {body: object{"password": "not a password"}},
		// The account's security in the settings of the sign-in.
		"putAccountPassword":  {body: object{"currentPassword": "not a password", "newPassword": "not a password either"}},
		"createEmailChange":   {body: object{"email": "nobody@example.com", "password": "not a password"}},
		"putOneTimeCodes":     {body: object{"setupToken": "not a proposal", "code": "123456", "password": "not a password"}},
		"deleteOneTimeCodes":  {body: object{"password": "not a password"}},
		"createRecoveryCodes": {body: object{"password": "not a password"}},
		"createPasskeySetup":  {body: object{"password": "not a password"}},
		"createPasskey":       {body: object{"setupToken": "not a challenge", "name": "Laptop", "credential": passkeyAnswer}},
		"deletePasskey":       {body: object{"password": "not a password"}},
		"putAccountDeletion":  {body: object{"email": "somebody@example.com"}},
		"createSpace":         {body: object{"name": "Another", "slug": "another"}},
		"updateSpace":         {body: object{"name": "Taken over"}, header: ifMatch(w.space.Etag)},
		"putSpaceDeletion":    {body: object{"slug": w.space.Slug}},
		"putSpaceRetention":   {body: object{"channels": 90, "directMessages": nil}, header: ifMatch(w.space.Etag)},
		"updateMember":        {body: object{"role": "admin"}},
		"createInvitation":    {body: object{"kind": "link"}},
		"createSpaceDomain":   {body: object{"domain": "planted.example"}},
		"putSpaceIcon":        {picture: w.picture},
		"createCustomEmoji":   {picture: w.picture},
		"putMemberAvatar":     {picture: w.picture},
		"putCustomStatus":     {body: object{"emoji": "🌴", "text": "planted", "expiresAt": time.Now().Add(time.Hour)}},
		"createGroup":         {body: object{"handle": "planted", "name": "Planted"}},
		"createRole":          {body: object{"name": "Planted", "permissions": []string{"messages.moderate"}}},
		"updateRole":          {body: object{"name": "Taken over"}, header: ifMatch(w.role.Etag)},
		"deleteRole":          {header: ifMatch(w.role.Etag)},
		"updateGroup":         {body: object{"name": "Taken over"}, header: ifMatch(w.group.Etag)},

		"createChannel":            {body: object{"name": "planted"}},
		"openDirectConversation":   {body: object{"memberIds": []string{w.member.String()}}},
		"updateConversation":       {body: object{"topic": "Taken over"}, header: ifMatch(w.channel.Etag)},
		"putConversationRetention": {body: object{"own": true, "days": 30}, header: ifMatch(w.channel.Etag)},
		"putReadState":             {body: object{"lastReadSeq": 0}},
		"markAllRead":              {body: object{}},
		"createMessage":            {body: object{"clientId": uuid.NewString(), "body": "planted"}},
		"updateMessage":            {body: object{"body": "rewritten"}},
		"createReply":              {body: object{"clientId": uuid.NewString(), "body": "planted"}},
		"putThreadReadState":       {body: object{"lastReadSeq": 0}},
		"runCommand":               {body: object{"clientId": uuid.NewString(), "text": "/me planted"}},
		"createFile":               {body: object{"name": "planted.txt", "size": 7}},
		"createScheduledMessage":   {body: object{"clientId": uuid.NewString(), "body": "planted", "sendAt": time.Now().Add(time.Hour)}},
		"updateScheduledMessage":   {body: object{"body": "rewritten"}, header: ifMatch(`"1"`)},
		"putDraft":                 {body: object{"text": "planted", "mentions": []object{}, "fileCount": 0}},
		"putThreadDraft":           {body: object{"text": "planted", "mentions": []object{}, "fileCount": 0}},
		"putSavedMessage":          {body: object{"remindAt": time.Now().Add(time.Hour)}, header: ifMatch(w.saved.Etag)},
		"putActivityVisit":         {body: object{"visitedAt": time.Now()}},
		"putNotificationLevel":     {body: object{"level": "muted"}},
		"putKeywords":              {body: object{"keywords": []string{"planted"}}, header: ifMatch(w.keywords.Etag)},
		"putPushSubscription":      {body: object{"endpoint": w.pushEndpoint}},
		"addConversationMembers":   {body: object{"groupId": w.group.Id}},

		"createBot":      {body: object{"name": "Planted"}},
		"updateBot":      {body: object{"name": "Taken over"}, header: ifMatch(w.bot.Etag)},
		"putBotPicture":  {picture: w.picture},
		"createBotToken": {body: object{"name": "planted", "scopes": []string{"messages:write"}}},

		"createIncomingWebhook": {body: object{"botId": w.bot.Id}},

		"createCustomCommand": {body: object{"name": "planted", "url": "https://hooks.example.com/planted", "botId": w.bot.Id}},
		"updateCustomCommand": {body: object{"name": "taken"}, header: ifMatch(w.command.Etag)},

		"createEventSubscription": {body: object{"url": w.receiver.url, "eventTypes": []string{"bot.mentioned"}}},
		"updateEventSubscription": {body: object{"eventTypes": []string{"bot.added"}}, header: ifMatch(w.subscription.Etag)},
		// The member's channel groups are theirs alone; the bodies are what they could send.
		"createChannelGroup":     {body: object{"name": "Planted"}},
		"updateChannelGroup":     {body: object{"name": "Taken over"}},
		"putChannelGroupChannel": {body: object{}},
		"putSidebarSection":      {body: object{"collapsed": true}},
		// A setting of the web client belongs to the account: the first value of a key needs no If-Match.
		"putClientSetting": {body: object{"value": object{"planted": true}}},

		"createWorkflow":    {body: object{"name": "Planted", "botId": w.bot.Id, "trigger": object{"kind": "manual"}}},
		"updateWorkflow":    {body: saved(w.workflow, object{"name": "Taken over"}), header: ifMatch(w.workflow.Etag)},
		"createWorkflowRun": {body: object{"workflowId": w.workflow.Id, "clientId": uuid.NewString()}},
		// The message of the world carries no buttons: the owner would choose one of a message that does.
		"createMessageChoice": {body: object{"buttonId": uuid.NewString()}},
		// Nor a form: the owner would send the answers to the form of a message that has one.
		"createFormSubmission": {body: object{"answers": object{}}},

		"createConversationLink":      {body: object{"title": "Planted", "url": "https://planted.example.com"}},
		"updateConversationLink":      {body: object{"url": "https://taken.example.com"}, header: ifMatch(w.link.Etag)},
		"putConversationLinkPosition": {body: object{"position": 0}},

		"createSpaceImport":       {body: object{"name": "planted.zip", "size": 1000}},
		"putSpaceImportSelection": {body: object{"channels": []object{{"id": "C1", "name": "planted"}}}},

		"createSharedChannel": {body: object{"token": strings.Repeat("A", 43), "name": "planted", "memberIds": []string{}}},

		// What a platform admin could send.
		"putPlatformSpaceSuspension":  {body: object{"reason": "planted"}},
		"putPlatformSpaceDeletion":    {body: object{"slug": w.space.Slug}},
		"createPlatformAccountLookup": {body: object{"email": "nobody@example.com"}},
	}
}

// queries are what an operation needs behind its path to succeed for the owner.
var queries = map[string]string{
	"countSpaceRetention": "?of=channels&days=30", "countConversationRetention": "?days=30",
	"searchMessages": "?query=hello", "createCustomEmoji": "?name=planted", "getApplicationRequest": "?request=unknown",
}

// path fills the placeholders of a path of the description.
func (w world) path(pattern string, space, member uuid.UUID) string {
	return strings.NewReplacer(
		"{spaceId}", space.String(),
		"{memberId}", member.String(),
		"{provider}", "company",
		"{invitationId}", w.invitation.String(),
		"{token}", w.token,
		"{conversationId}", w.channel.Id.String(),
		"{messageId}", w.message.String(),
		"{fileId}", w.file.String(),
		"{linkId}", w.link.Id.String(),
		"{scheduledMessageId}", w.scheduled.String(),
		"{groupId}", w.group.Id.String(),
		"{roleId}", w.role.Id.String(),
		"{emoji}", "%F0%9F%91%8D",
		"{botId}", w.bot.Id.String(),
		"{tokenId}", w.botToken.String(),
		"{webhookId}", w.webhook.String(),
		"{channelGroupId}", w.channelGroup.String(),
		"{commandId}", w.command.Id.String(),
		"{subscriptionId}", w.subscription.Id.String(),
		"{deliveryId}", w.delivery.String(),
		"{section}", "channels",
		"{workflowId}", w.workflow.Id.String(),
		"{runId}", w.run.String(),
		"{callId}", w.call.String(),
		"{position}", "0",
		"{key}", "hotkeys-other",
		"{emojiId}", w.emoji.String(),
		"{importId}", w.imported.String(),
		"{domainId}", w.domain.String(),
		// The world has no connected application: what these tests look at is decided before anybody looks for it.
		"{connectionId}", uuid.NewString(),
		"{passkeyId}", uuid.NewString(),
	).Replace(pattern)
}

// send sends the operation the way the web client does, with or without the marks of a writing request.
func (a *app) send(t *testing.T, client *http.Client, w world, op api.Operation, space, member uuid.UUID, header map[string]string) answer {
	t.Helper()
	path := w.path(op.Path, space, member)
	if strings.ContainsAny(path, "{}") {
		t.Fatalf("%s: the path %s has a placeholder this test does not fill", op.ID, op.Path)
	}
	path += queries[op.ID]
	all := map[string]string{}
	for name, value := range header {
		all[name] = value
	}
	var payload *strings.Reader
	request := w.bodies()[op.ID]
	for name, value := range request.header {
		all[name] = value
	}
	if request.picture != nil {
		all["Content-Type"] = "application/octet-stream"
		return a.request(t, client, op.Method, path, all, bytes.NewReader(request.picture))
	}
	if request.body == nil {
		return a.request(t, client, op.Method, path, all, nil)
	}
	encoded, err := json.Marshal(request.body)
	if err != nil {
		t.Fatal(err)
	}
	payload = strings.NewReader(string(encoded))
	all["Content-Type"] = "application/json"
	return a.request(t, client, op.Method, path, all, payload)
}

// fingerprint is everything the database holds about the spaces, their members and invitations, what is
// said in them, the audit log and the queue: equal before and after means nothing was written.
func (a *app) fingerprint(t *testing.T) string {
	t.Helper()
	var sum string
	err := a.Owner(t).QueryRow(context.Background(), `
		select md5(string_agg(row, '|' order by row)) from (
			select 'space ' || t::text as row from spaces t
			union all select 'membership ' || t::text from memberships t
			union all select 'invitation ' || t::text from invitations t
			union all select 'domain ' || t::text from space_domains t
			union all select 'audit ' || t::text from audit_events t
			union all select 'platform audit ' || t::text from platform_audit_events t
			union all select 'conversation ' || t::text from conversations t
			union all select 'conversation member ' || t::text from conversation_members t
			union all select 'message ' || t::text from messages t
			union all select 'reaction ' || t::text from reactions t
			union all select 'pin ' || t::text from pinned_messages t
			union all select 'link ' || t::text from conversation_links t
			union all select 'call ' || t::text from calls t
			union all select 'call participant ' || t::text from call_participants t
			union all select 'call join ' || t::text from call_joins t
			union all select 'mention ' || t::text from mentions t
			union all select 'thread subscription ' || t::text from thread_subscriptions t
			union all select 'file ' || t::text from files t
			union all select 'scheduled ' || t::text from scheduled_messages t
			union all select 'draft ' || t::text from drafts t
			union all select 'saved ' || t::text from saved_messages t
			union all select 'link preview ' || t::text from link_previews t
			union all select 'forwarded message ' || t::text from message_forwards t
			union all select 'search ' || t::text from message_search t
			union all select 'notification ' || t::text from notifications t
			union all select 'role ' || t::text from space_roles t
			union all select 'group ' || t::text from user_groups t
			union all select 'group member ' || t::text from user_group_members t
			union all select 'channel group ' || t::text from channel_groups t
			union all select 'channel group entry ' || t::text from channel_group_entries t
			union all select 'sidebar section ' || t::text from sidebar_sections t
			union all select 'keyword ' || t::text from notification_keywords t
			union all select 'push subscription ' || t::text from push_subscriptions t
			union all select 'client setting ' || t::text from client_settings t
			union all select 'account ' || t::text from accounts t
			union all select 'avatar ' || account_id::text || id::text || md5(data) from account_avatars
			union all select 'icon ' || space_id::text || id::text || md5(data) from space_icons
			union all select 'emoji ' || (t.space_id, t.id, t.name, t.image_id, t.created_by, t.removed_at)::text || md5(t.data)
				|| coalesce(md5(t.animation), '') from custom_emoji t
			union all select 'emoji use ' || t::text from custom_emoji_uses t
			union all select 'member avatar ' || space_id::text || member_id::text || id::text || md5(data) from member_avatars
			union all select 'bot ' || t::text from bots t
			union all select 'token ' || (t.space_id, t.id, t.member_id, t.name, t.scopes, t.expires_at, t.revoked_at)::text
				from api_tokens t
			union all select 'webhook ' || t::text from incoming_webhooks t
			union all select 'command ' || t::text from custom_commands t
			union all select 'command response ' || t::text from command_responses t
			union all select 'event subscription ' || t::text from event_subscriptions t
			union all select 'event delivery ' || t::text from event_deliveries t
			union all select 'event delivery budget ' || t::text from event_delivery_budgets t
			union all select 'workflow ' || t::text from workflows t
			union all select 'workflow channel ' || t::text from workflow_channels t
			union all select 'workflow run ' || t::text from workflow_runs t
			union all select 'workflow run step ' || t::text from workflow_run_steps t
			union all select 'workflow request budget ' || t::text from workflow_request_budgets t
			union all select 'shared conversation ' || t::text from shared_conversations t
			union all select 'external member ' || t::text from external_members t
			union all select 'channel invitation ' || t::text from channel_invitations t
			union all select 'import ' || t::text from space_imports t
			union all select 'import channel ' || t::text from import_channels t
			union all select 'import person ' || t::text from import_people t
			union all select 'imported member ' || t::text from imported_members t
			union all select 'message copy ' || t::text from message_copies t
			union all select 'job ' || kind || ' ' || args::text from river.river_job
		) rows`).Scan(&sum)
	if err != nil {
		t.Fatal(err)
	}
	return sum
}

func withoutRequestID(t *testing.T, body []byte) string {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("body is not JSON: %q", body)
	}
	delete(decoded, "requestId")
	encoded, err := json.Marshal(decoded)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

// outsider is somebody a space is closed to.
type outsider struct {
	name string
	who  *person
	// members are the member ids the outsider aims at: somebody else's and, if they had one, their own.
	members []uuid.UUID
}

// closedTo sends every operation the description has for a space as each of outsiders, and fails the test unless every
// answer is the one of a space that does not exist, and nothing has changed.
func (a *app) closedTo(t *testing.T, w world, outsiders []outsider) {
	t.Helper()
	before := a.fingerprint(t)
	covered := 0
	for _, op := range api.LoadDescription(t).Operations {
		if !strings.Contains(op.Path, "{spaceId}") {
			continue
		}
		covered++
		header := map[string]string{}
		if op.Method != http.MethodGet {
			header = a.writing()
		}
		// What a space that does not exist answers; an outsider must not be able to tell the difference.
		nowhere := a.send(t, w.owner.client, w, op, uuid.New(), w.member, header)
		if !nowhere.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s on a space that does not exist: status %d, body %q", op.ID, nowhere.status, nowhere.body)
			continue
		}
		for _, outsider := range outsiders {
			for _, member := range outsider.members {
				got := a.send(t, outsider.who.client, w, op, w.space.Id, member, header)
				if !got.failed(t, http.StatusNotFound, "not_found") {
					t.Errorf("%s by %s: status %d, body %q, want 404 not_found", op.ID, outsider.name, got.status, got.body)
					continue
				}
				if withoutRequestID(t, got.body) != withoutRequestID(t, nowhere.body) {
					t.Errorf("%s by %s answers %q, a space that does not exist answers %q", op.ID, outsider.name, got.body, nowhere.body)
				}
			}
		}
	}
	if covered < 50 {
		t.Errorf("only %d operations are bound to a space; the description lost some or the test does not find them", covered)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests of outsiders changed something in the database")
	}
}

// The rule of AGENTS.md, for every operation the description has: whoever is no active member of a space
// gets the answer of a space that does not exist, and changes nothing. A new operation under
// /spaces/{spaceId} is covered the moment it enters the description.
func TestEveryOperationOnASpaceIsClosedToOutsiders(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	ada := w.owner

	// Outsiders of every kind, each with a space of their own, so that being somewhere does not help.
	eve := a.person(t, "eve")
	a.space(t, eve, "globex")
	rex, dee, gus := a.person(t, "rex"), a.person(t, "dee"), a.person(t, "gus")
	rexMember := a.join(t, ada, w.space, rex, "admin").Id
	deeMember := a.join(t, ada, w.space, dee, "admin").Id
	a.invite(t, ada, w.space, gus.email)
	if got := a.call(t, ada, http.MethodDelete, memberPath(w.space, rexMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(w.space, deeMember), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	// The etag moved with nothing; the outsiders get the current one, the best case for them.
	w.space = into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(w.space), nil), http.StatusOK)
	a.closedTo(t, w, []outsider{
		{"somebody who never was a member", eve, []uuid.UUID{w.member}},
		{"somebody who was removed", rex, []uuid.UUID{w.member, rexMember}},
		{"somebody who is deactivated", dee, []uuid.UUID{w.member, deeMember}},
		{"somebody who is invited but has not accepted", gus, []uuid.UUID{w.member}},
	})
	// The owner can do with the same requests what the outsiders could not.
	renamed := a.send(t, ada.client, w, api.Operation{ID: "updateSpace", Method: http.MethodPatch, Path: "/api/v1/spaces/{spaceId}"}, w.space.Id, w.member, a.writing())
	if renamed.status != http.StatusOK {
		t.Errorf("the request the outsiders sent, sent by the owner: status %d, body %q", renamed.status, renamed.body)
	}
}

// pastTheMembership are the operations on a conversation that are meant for somebody who does not belong to
// it: owners clean up private channels nobody active is left in (docs/specification.md 3.5), and set how long every
// channel keeps its messages (3.35). Everybody else is refused before the conversation is looked for, so that the refusal
// is the same whether it exists or not. private_channels_integration_test.go and internal/spaces check what owners get.
var pastTheMembership = map[string]bool{
	"deletePrivateChannel": true, "putConversationRetention": true, "countConversationRetention": true,
}

// Inside a space the same holds for what is not everybody's: a private channel and a direct conversation
// are there for who is in them, and for nobody else they do not exist, whatever role they hold in the
// space. A new operation under /conversations/{conversationId} is covered the moment it enters the
// description.
func TestEveryOperationOnAConversationIsClosedToWhoIsNotInIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	ada := w.owner
	// An admin is the member of the space who may do the most without being in the conversation.
	sam := a.person(t, "sam")
	samMember := a.join(t, ada, w.space, sam, "admin").Id

	secret := a.channel(t, ada, w.space, "secret", object{"private": true})
	whispered := a.say(t, ada, w.space, secret.Id, "between us")
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(w.space, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{w.member}}), http.StatusCreated)
	told := a.say(t, ada, w.space, direct.Id, "just you")
	// The outsider gets the current version of what they aim at, the best case for them.
	hidden := map[string]world{"a private channel": w, "a direct conversation": w}
	for name, target := range map[string]struct {
		conversation, message uuid.UUID
	}{"a private channel": {secret.Id, whispered.Id}, "a direct conversation": {direct.Id, told.Id}} {
		aimed := hidden[name]
		aimed.channel, aimed.message = a.conversation(t, ada, w.space, target.conversation), target.message
		hidden[name] = aimed
	}
	nothing := w
	nothing.channel.Id, nothing.message = uuid.New(), uuid.New()

	before := a.fingerprint(t)
	covered := 0
	for _, op := range api.LoadDescription(t).Operations {
		if !strings.Contains(op.Path, "{conversationId}") {
			continue
		}
		covered++
		header := map[string]string{}
		if op.Method != http.MethodGet {
			header = a.writing()
		}
		status, code := http.StatusNotFound, "not_found"
		if pastTheMembership[op.ID] {
			status, code = http.StatusForbidden, "forbidden"
		}
		// What a conversation that does not exist answers; nobody must be able to tell the difference.
		nowhere := a.send(t, sam.client, nothing, op, w.space.Id, samMember, header)
		if !nowhere.failed(t, status, code) {
			t.Errorf("%s on a conversation that does not exist: status %d, body %q", op.ID, nowhere.status, nowhere.body)
			continue
		}
		for name, aimed := range hidden {
			// Aimed at somebody who is in it, and at oneself: to get in, or to be told one is not.
			for _, member := range []uuid.UUID{w.member, samMember} {
				got := a.send(t, sam.client, aimed, op, w.space.Id, member, header)
				if !got.failed(t, status, code) {
					t.Errorf("%s on %s by an admin who is not in it: status %d, body %q, want %d %s", op.ID, name, got.status, got.body, status, code)
					continue
				}
				if withoutRequestID(t, got.body) != withoutRequestID(t, nowhere.body) {
					t.Errorf("%s on %s answers %q, a conversation that does not exist answers %q", op.ID, name, got.body, nowhere.body)
				}
			}
		}
	}
	if covered < 24 {
		t.Errorf("only %d operations are bound to a conversation; the description lost some or the test does not find them", covered)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests of somebody who is not in a conversation changed something in the database")
	}
	// Who is in it can do with the same request what the admin could not.
	said := a.send(t, ada.client, hidden["a private channel"],
		api.Operation{ID: "createMessage", Method: http.MethodPost, Path: "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages"},
		w.space.Id, w.member, a.writing())
	if said.status != http.StatusCreated {
		t.Errorf("the request the admin sent, sent by a member of the channel: status %d, body %q", said.status, said.body)
	}
}

// Every operation except the open ones needs a session, and every writing one the header and the origin
// of the web client (docs/specification.md 5.3), whatever else it checks.
func TestEveryOperationNeedsASessionAndWritingOnesTheMarksOfTheClient(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	w := a.world(t)
	anonymous := a.browser(t)
	operations := api.LoadDescription(t).Operations
	before := a.fingerprint(t)

	for _, op := range operations {
		// The routes of the sign-in are open too; what they answer without a session, and what they write, is the
		// business of sign_in_integration_test.go.
		if op.Public && slices.Contains(api.SignInPaths, op.Method+" "+op.Path) {
			continue
		}
		got := a.send(t, anonymous, w, op, w.space.Id, w.member, a.writing())
		if op.Public {
			if got.status != http.StatusOK && got.status != http.StatusNoContent {
				t.Errorf("%s is open, but answers without a session with status %d", op.ID, got.status)
			}
			continue
		}
		if !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
			t.Errorf("%s without a session: status %d, body %q", op.ID, got.status, got.body)
		}
	}

	rejected := map[string]map[string]string{
		"nothing":        {},
		"header only":    {"X-Nacho-Csrf": "1"},
		"origin only":    {"Origin": a.origin},
		"foreign origin": {"X-Nacho-Csrf": "1", "Origin": "https://evil.example"},
	}
	writing := 0
	for _, op := range operations {
		if op.Method == http.MethodGet {
			continue
		}
		writing++
		for name, header := range rejected {
			got := a.send(t, w.owner.client, w, op, w.space.Id, w.member, header)
			if !got.failed(t, http.StatusForbidden, "origin_rejected") {
				t.Errorf("%s with %s: status %d, body %q", op.ID, name, got.status, got.body)
			}
		}
	}
	if writing < 30 {
		t.Errorf("only %d writing operations; the description lost some or the test does not find them", writing)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("rejected requests changed something in the database")
	}
	if got := a.call(t, w.owner, http.MethodGet, "/api/v1/account", nil); got.status != http.StatusOK {
		t.Errorf("rejected requests ended the session: status %d", got.status)
	}
}
