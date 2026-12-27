// Package commands runs what somebody types after a slash in the input of a conversation
// (docs/specification.md 3.10). A command is a second way to something a route does already: each one
// calls the entry point of the package that owns the action, which checks the rights of the acting member
// as it does for the route. Nothing here touches the database itself. The custom commands of a space are the
// exception: they call a system of the space, outside of every transaction (custom.go).
package commands

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const (
	// MaxCommandLength is how long the input of a command may be: a message of full length behind the
	// longest name of a command.
	MaxCommandLength = chat.MaxMessageLength + 100
	// maxNamed bounds how many members one command names: nobody opens a direct conversation with more.
	maxNamed = 20
	// whoShown is how many members /who lists by name.
	whoShown = 50

	shrug = `¯\\\_(ツ)\_/¯`
)

var (
	memberToken  = regexp.MustCompile(`^<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>`)
	channelToken = regexp.MustCompile(`^<#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>$`)
)

type Service struct {
	accounts *accounts.Service
	spaces   *spaces.Service
	chat     *chat.Service
	// caller calls the systems of custom commands; nil where the installation switched outbound integrations
	// off, and then no custom command runs.
	caller  Caller
	running running
	now     func() time.Time
}

func NewService(accountService *accounts.Service, spaceService *spaces.Service, chatService *chat.Service, caller Caller) *Service {
	return &Service{accounts: accountService, spaces: spaceService, chat: chatService, caller: caller, now: time.Now}
}

// call is one command as somebody sent it.
type call struct {
	actor        spaces.Actor
	account      openapi.Account
	language     string
	spaceID      uuid.UUID
	memberID     uuid.UUID
	conversation openapi.Conversation
	args         string
	clientID     uuid.UUID
	threadRootID *uuid.UUID
}

// argKind is what a command takes behind its name.
type argKind int

const (
	// noArgs: nothing. Whatever follows the name is a mistake, not something to pass over: "/leave later"
	// must not leave.
	noArgs argKind = iota
	// plainArgs: text that is stored as it was typed, a topic or a name.
	plainArgs
	// mentionArgs: members, channels or the body of a message. A client puts ids in place of the names it
	// shows, as it does for a message.
	mentionArgs
)

type command struct {
	name string
	// usage and description are what the input shows, by language.
	usage       map[string]string
	description map[string]string
	args        argKind
	run         func(ctx context.Context, s *Service, c call) (openapi.CommandResult, error)
}

func both(text string) map[string]string {
	return map[string]string{locale.German: text, locale.English: text}
}

func texts(german, english string) map[string]string {
	return map[string]string{locale.German: german, locale.English: english}
}

// builtin are the commands of v1 in the order the input shows them.
var builtin []command

// The list is filled here because /help reads it.
func init() {
	builtin = []command{
		{"me", texts("/me Text", "/me text"), texts("Sagen, was du gerade machst", "Say what you are doing"), mentionArgs, runMe},
		{"shrug", texts("/shrug [Text]", "/shrug [text]"), texts(`Nachricht mit ¯\_(ツ)_/¯ am Ende senden`, `Send a message ending in ¯\_(ツ)_/¯`), mentionArgs, runShrug},
		{"dm", texts("/dm @mitglied [Text]", "/dm @member [text]"), texts("Direktnachricht öffnen und gleich etwas senden", "Open a direct message and send something right away"), mentionArgs, runDM},
		{"join", both("/join #channel"), texts("Einem öffentlichen Channel beitreten", "Join a public channel"), mentionArgs, runJoin},
		{"leave", both("/leave"), texts("Diesen Channel verlassen", "Leave this channel"), noArgs, runLeave},
		{"invite", texts("/invite @mitglied", "/invite @member"), texts("Mitglied zu diesem Channel hinzufügen", "Add a member to this channel"), mentionArgs, runInvite},
		{"remove", texts("/remove @mitglied", "/remove @member"), texts("Mitglied aus diesem Channel entfernen", "Remove a member from this channel"), mentionArgs, runRemove},
		{"topic", texts("/topic [Text]", "/topic [text]"), texts("Thema des Channels setzen oder leeren", "Set or clear the topic of the channel"), plainArgs, runTopic},
		{"rename", both("/rename name"), texts("Channel umbenennen", "Rename the channel"), plainArgs, runRename},
		{"archive", both("/archive"), texts("Channel archivieren", "Archive the channel"), noArgs, runArchive},
		{"mute", both("/mute"), texts("Diese Konversation stumm stellen", "Mute this conversation"), noArgs, runMute},
		{"unmute", both("/unmute"), texts("Diese Konversation wieder laut stellen", "Unmute this conversation"), noArgs, runUnmute},
		{"search", texts("/search Begriff", "/search term"), texts("Nachrichten und Dateien durchsuchen", "Search messages and files"), plainArgs, runSearch},
		{"who", both("/who"), texts("Zeigen, wer dieser Konversation angehört", "Show who belongs to this conversation"), noArgs, runWho},
		{"away", both("/away"), texts("Sich abwesend melden", "Set yourself away"), noArgs, runAway},
		{"active", both("/active"), texts("Wieder da: abwesend zurücknehmen", "Back again: stop being away"), noArgs, runActive},
		{"status", texts("/status [:emoji:] Text | clear", "/status [:emoji:] text | clear"), texts("Einen eigenen Status setzen oder löschen", "Set or clear a status of your own"), plainArgs, runStatus},
		{"pause", texts("/pause 30m | 1h | 2h | morgen | montag | 18:00", "/pause 30m | 1h | 2h | tomorrow | monday | 18:00"), texts("Benachrichtigungen pausieren", "Pause your notifications"), plainArgs, runPause},
		{"resume", both("/resume"), texts("Wieder benachrichtigen lassen", "Be notified again"), noArgs, runResume},
		{"help", both("/help"), texts("Alle Commands zeigen", "Show all commands"), noArgs, runHelp},
	}
}

// offers returns the arguments the input offers behind the name, nil for a command that has none to offer.
func (c command) offers(language string) *[]openapi.CommandChoice {
	choices := make([]openapi.CommandChoice, 0, len(pauses))
	switch c.name {
	case "pause":
		for _, pause := range pauses {
			choices = append(choices, openapi.CommandChoice{Value: pause.value[language], Label: pause.label[language]})
		}
	case "status":
		choices = append(choices, openapi.CommandChoice{Value: clearStatus, Label: clearStatusLabel[language]})
	default:
		return nil
	}
	return &choices
}

func find(name string) (command, bool) {
	for _, known := range builtin {
		if known.name == name {
			return known, true
		}
	}
	return command{}, false
}

// reader returns the account of the acting person and the language they read: what the account has chosen, otherwise
// what their browser prefers.
func (s *Service) reader(ctx context.Context, actor spaces.Actor) (openapi.Account, string, error) {
	account, err := s.accounts.Get(ctx, caller(actor))
	if err != nil {
		return openapi.Account{}, "", err
	}
	return account, locale.Resolve(string(account.Locale), actor.Language), nil
}

func caller(actor spaces.Actor) accounts.Caller {
	return accounts.Caller{AccountID: actor.AccountID, PlatformAdmin: actor.PlatformAdmin}
}

// List returns the commands of a space as its input offers them, in the language of the account: the built-in ones,
// then those of the space by name.
func (s *Service) List(ctx context.Context, actor spaces.Actor, spaceID uuid.UUID) (openapi.CommandList, error) {
	list := openapi.CommandList{Items: []openapi.Command{}}
	// Commands belong to a space, so that a space can have its own later: only its members see them.
	if _, err := s.spaces.Get(ctx, actor, spaceID); err != nil {
		return list, err
	}
	_, language, err := s.reader(ctx, actor)
	if err != nil {
		return list, err
	}
	for _, known := range builtin {
		list.Items = append(list.Items, openapi.Command{
			Name: known.name, Usage: known.usage[language], Description: known.description[language],
			Mentions: known.args == mentionArgs, Source: openapi.Builtin, Choices: known.offers(language),
		})
	}
	customs, err := s.customs(ctx, actor, spaceID)
	if err != nil {
		return list, err
	}
	list.Items = append(list.Items, customs...)
	return list, nil
}

func invalidText(code string) error {
	return invalidField("text", code)
}

func invalidField(field, code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: code}})
}

// parse splits the input in field into the name of the command and what follows it.
func parse(field, text string) (name, args string, err error) {
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", "", invalidField(field, apierror.FieldInvalid)
	}
	if utf8.RuneCountInString(text) > MaxCommandLength {
		return "", "", invalidField(field, apierror.FieldTooLong)
	}
	rest, ok := strings.CutPrefix(text, "/")
	if !ok {
		return "", "", invalidField(field, apierror.FieldInvalid)
	}
	// The name ends at the first white space, also when that is the end of a line.
	name = rest
	if end := strings.IndexFunc(rest, unicode.IsSpace); end >= 0 {
		name, args = rest[:end], rest[end:]
	}
	if name == "" {
		return "", "", invalidField(field, apierror.FieldInvalid)
	}
	return strings.ToLower(name), strings.TrimSpace(args), nil
}

// Run executes the command in text for the acting member, in the conversation whose input it was typed
// into. A command that does not exist is refused; it is never stored as a message.
//
// The input comes twice where the client sends both: text with ids in place of the members and channels
// chosen in it, plainText with their names, as the field shows them. The command decides which one it
// reads, so that the client need not know the list of commands to send one (docs/specification.md 3.10).
func (s *Service) Run(ctx context.Context, actor spaces.Actor, spaceID, conversationID uuid.UUID, body openapi.CommandRun) (openapi.CommandResult, error) {
	name, args, err := parse("text", body.Text)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	// Who cannot see the conversation learns nothing about commands either.
	conversation, err := s.chat.GetConversation(ctx, actor.Principal(), spaceID, conversationID)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	known, ok := find(name)
	if !ok {
		return s.runCustom(ctx, actor, spaceID, conversation, name, args, body)
	}
	// What the list calls `mentions` decides: whatever reads no ids reads the input as typed. A command that
	// reads ids leaves plainText aside, also its length: a name can be longer than the id in its place.
	read := args
	if known.args != mentionArgs && body.PlainText != nil {
		var typedName string
		if typedName, read, err = parse("plainText", *body.PlainText); err != nil {
			return openapi.CommandResult{}, err
		}
		// Both texts are the same input: one that names another command is no such pair.
		if typedName != name {
			return openapi.CommandResult{}, invalidField("plainText", apierror.FieldInvalid)
		}
	}
	// Wrong arguments are a mistake in the text of the command, whichever of the two brings them.
	if known.args == noArgs && (args != "" || read != "") {
		return openapi.CommandResult{}, invalidText(apierror.FieldInvalid)
	}
	args = read
	space, err := s.spaces.Get(ctx, actor, spaceID)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	account, language, err := s.reader(ctx, actor)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	result, err := known.run(ctx, s, call{
		actor: actor, account: account, language: language, spaceID: spaceID, memberID: space.Membership.MemberId,
		conversation: conversation, args: args, clientID: body.ClientId, threadRootID: body.ThreadRootId,
	})
	result.Command = known.name
	return result, err
}

// asText turns what is wrong with a field of the action behind a command into what is wrong with the text
// of the command: its body has no other field the person could have filled in.
func asText(err error) error {
	var refusal *apierror.Error
	if !errors.As(err, &refusal) || len(refusal.Fields) == 0 {
		return err
	}
	fields := make([]apierror.FieldError, 0, 1)
	for _, field := range refusal.Fields {
		if field.Field == "clientId" {
			fields = append(fields, field)
			continue
		}
		fields = append(fields, apierror.FieldError{Field: "text", Code: field.Code})
	}
	return apierror.InvalidFields(fields)
}

// named reads the members a command names at the start of its arguments, with or without commas between
// them, and what follows them.
func named(args string) (members []uuid.UUID, rest string, err error) {
	rest = args
	for {
		match := memberToken.FindStringSubmatch(rest)
		if match == nil {
			break
		}
		id, parseErr := uuid.Parse(match[1])
		if parseErr != nil {
			return nil, "", invalidText(apierror.FieldInvalid)
		}
		if len(members) == maxNamed {
			return nil, "", invalidText(apierror.FieldInvalid)
		}
		members = append(members, id)
		rest = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(rest[len(match[0]):]), ","))
	}
	if len(members) == 0 {
		// A name that was typed and not chosen is no member: names are not unique.
		code := apierror.FieldInvalid
		if args == "" {
			code = apierror.FieldRequired
		}
		return nil, "", invalidText(code)
	}
	return members, rest, nil
}

// oneNamed is named for a command that takes one member and nothing else. Several would be several
// actions of which some could fail after others took effect.
func oneNamed(args string) (uuid.UUID, error) {
	members, rest, err := named(args)
	if err != nil {
		return uuid.Nil, err
	}
	if len(members) != 1 || rest != "" {
		return uuid.Nil, invalidText(apierror.FieldInvalid)
	}
	return members[0], nil
}

// ranAt reports whether the command was run in this conversation, and in this thread or outside of any.
func (c call) ranAt(conversationID uuid.UUID, root *uuid.UUID) bool {
	inThread := root != nil && c.threadRootID != nil && *root == *c.threadRootID
	return conversationID == c.conversation.Id && (inThread || root == nil && c.threadRootID == nil)
}

func (c call) send(ctx context.Context, s *Service, conversationID uuid.UUID, kind openapi.MessageKind, body string, root *uuid.UUID) (openapi.CommandResult, error) {
	message, _, err := s.chat.Send(ctx, c.actor.Principal(), c.spaceID, conversationID, chat.Post{
		ClientID: c.clientID, Body: body, Kind: kind, ThreadRootID: root,
		// What is said elsewhere (/dm) leaves alone what the person had begun to write there.
		FromComposer: c.ranAt(conversationID, root),
	})
	if err != nil {
		return openapi.CommandResult{}, asText(err)
	}
	return openapi.CommandResult{Message: &message}, nil
}

func runMe(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	if c.args == "" {
		return openapi.CommandResult{}, invalidText(apierror.FieldRequired)
	}
	return c.send(ctx, s, c.conversation.Id, openapi.Action, c.args, c.threadRootID)
}

func runShrug(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	body := shrug
	if c.args != "" {
		body = c.args + " " + shrug
	}
	return c.send(ctx, s, c.conversation.Id, openapi.Text, body, c.threadRootID)
}

func runDM(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	members, text, err := named(c.args)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	direct, _, err := s.chat.OpenDirectConversation(ctx, c.actor.Principal(), c.spaceID, openapi.DirectConversationOpen{MemberIds: members})
	if err != nil {
		return openapi.CommandResult{}, asText(err)
	}
	result := openapi.CommandResult{}
	if text != "" {
		if result, err = c.send(ctx, s, direct.Id, openapi.Text, text, nil); err != nil {
			return openapi.CommandResult{}, err
		}
	}
	result.ConversationId = &direct.Id
	return result, nil
}

func runJoin(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	if c.args == "" {
		return openapi.CommandResult{}, invalidText(apierror.FieldRequired)
	}
	var channelID uuid.UUID
	if match := channelToken.FindStringSubmatch(c.args); match != nil {
		id, err := uuid.Parse(match[1])
		if err != nil {
			return openapi.CommandResult{}, invalidText(apierror.FieldInvalid)
		}
		channelID = id
	} else {
		channel, err := s.chat.ChannelByName(ctx, c.actor.Principal(), c.spaceID, strings.TrimPrefix(c.args, "#"))
		if err != nil {
			return openapi.CommandResult{}, err
		}
		channelID = channel.Id
	}
	if _, _, err := s.chat.AddConversationMember(ctx, c.actor.Principal(), c.spaceID, channelID, c.memberID); err != nil {
		return openapi.CommandResult{}, err
	}
	return openapi.CommandResult{ConversationId: &channelID}, nil
}

func runLeave(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	if err := s.chat.RemoveConversationMember(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, c.memberID); err != nil {
		return openapi.CommandResult{}, err
	}
	left := true
	return openapi.CommandResult{Left: &left}, nil
}

func runInvite(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	memberID, err := oneNamed(c.args)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	_, _, err = s.chat.AddConversationMember(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, memberID)
	return openapi.CommandResult{}, err
}

func runRemove(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	memberID, err := oneNamed(c.args)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	if err := s.chat.RemoveConversationMember(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, memberID); err != nil {
		return openapi.CommandResult{}, err
	}
	result := openapi.CommandResult{}
	if memberID == c.memberID {
		left := true
		result.Left = &left
	}
	return result, nil
}

// change changes the channel the command was typed in. A command says what shall be there, not what to
// change in something the person looked at: it reads the version itself, and the last word wins. That is
// the one thing a command does differently from the route (AGENTS.md).
func (c call) change(ctx context.Context, s *Service, update openapi.ConversationUpdate) (openapi.CommandResult, error) {
	etag := c.conversation.Etag
	_, err := s.chat.UpdateConversation(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, &etag, update)
	return openapi.CommandResult{}, asText(err)
}

func runTopic(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	return c.change(ctx, s, openapi.ConversationUpdate{Topic: &c.args})
}

func runRename(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	name := strings.TrimPrefix(c.args, "#")
	if name == "" {
		return openapi.CommandResult{}, invalidText(apierror.FieldRequired)
	}
	return c.change(ctx, s, openapi.ConversationUpdate{Name: &name})
}

func runArchive(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	archived := true
	return c.change(ctx, s, openapi.ConversationUpdate{Archived: &archived})
}

func (c call) setAway(ctx context.Context, s *Service, away bool) (openapi.CommandResult, error) {
	_, err := s.spaces.UpdateMember(ctx, c.actor, c.spaceID, c.memberID, openapi.MemberUpdate{Away: &away})
	return openapi.CommandResult{}, err
}

func runAway(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	return c.setAway(ctx, s, true)
}

func runActive(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	return c.setAway(ctx, s, false)
}

func (c call) notify(ctx context.Context, s *Service, level openapi.NotificationLevel) (openapi.CommandResult, error) {
	_, err := s.chat.SetNotificationLevel(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, openapi.NotificationLevelUpdate{Level: level})
	return openapi.CommandResult{}, err
}

func runMute(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	return c.notify(ctx, s, openapi.Muted)
}

// runUnmute gives the conversation back the level of its kind: what it had before it was muted is not
// kept, and a command says what shall hold.
func runUnmute(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	return c.notify(ctx, s, chat.DefaultNotificationLevel(c.conversation.Kind))
}

// runSearch opens the search: the client shows what it finds. The command checks the query as the search
// does and runs nothing itself.
func runSearch(_ context.Context, _ *Service, c call) (openapi.CommandResult, error) {
	fields := &validate.Fields{}
	query := chat.SearchQuery(fields, "text", c.args)
	if err := fields.Err(); err != nil {
		return openapi.CommandResult{}, err
	}
	return openapi.CommandResult{Search: &query}, nil
}

func mention(id uuid.UUID) string {
	return "<@" + id.String() + ">"
}

func runWho(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	size := whoShown
	members, err := s.chat.ListConversationMembers(ctx, c.actor.Principal(), c.spaceID, c.conversation.Id, nil, &size, false)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	reply := openapi.CommandReply{Mentions: []openapi.MemberRef{}}
	names := make([]string, 0, len(members.Items))
	for _, entry := range members.Items {
		names = append(names, mention(entry.Member.Id))
		reply.Mentions = append(reply.Mentions, entry.Member)
	}
	reply.Body = whoText(c.language, strings.Join(names, ", "), c.conversation.MemberCount-len(names))
	return openapi.CommandResult{Reply: &reply}, nil
}

// codeSpan writes text as inline code in Markdown: between more backticks than the text has in a row, so that a usage
// hint with backticks stays one span.
func codeSpan(text string) string {
	longest, run := 0, 0
	for _, r := range text {
		if r != '`' {
			run = 0
			continue
		}
		run++
		longest = max(longest, run)
	}
	fence := strings.Repeat("`", longest+1)
	if longest == 0 {
		return fence + text + fence
	}
	return fence + " " + text + " " + fence
}

func runHelp(ctx context.Context, s *Service, c call) (openapi.CommandResult, error) {
	var body strings.Builder
	for _, known := range builtin {
		body.WriteString("- `" + known.usage[c.language] + "` – " + known.description[c.language] + "\n")
	}
	// Then the space's own commands that run, as the list of commands has them (docs/specification.md 3.10).
	customs, err := s.customs(ctx, c.actor, c.spaceID)
	if err != nil {
		return openapi.CommandResult{}, err
	}
	for _, command := range customs {
		line := "- " + codeSpan(command.Usage)
		if command.Description != "" {
			line += " – " + command.Description
		}
		body.WriteString(line + "\n")
	}
	body.WriteString("\n" + helpHint(c.language))
	return openapi.CommandResult{Reply: &openapi.CommandReply{Body: body.String(), Mentions: []openapi.MemberRef{}}}, nil
}
