package spaces

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Custom slash commands (docs/specification.md 3.10): a space's own command calls an address of the team's systems
// and answers as one bot of the space. Whoever may manage bots defines them; every member runs them where they may
// write. The definitions, their secrets and the addresses for later answers live here; internal/commands makes the
// call, outside of every transaction, and asks this package for what it needs before and after.

// Limits of custom commands. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxCustomCommandsPerSpace   = 100
	MaxCommandNameLength        = 32
	MaxCommandDescriptionLength = 200
	MaxCommandUsageLength       = 100
	MaxCommandURLLength         = 2000
	// CommandResponseUses and CommandResponseValidity bound the answer address of a call (responseUrl).
	CommandResponseUses     = 5
	CommandResponseValidity = 30 * time.Minute

	// commandSecretPurpose binds the sealed secret of a command to what it is: it opens as nothing else.
	commandSecretPurpose = "custom-command-secret"
)

// commandName is what a custom command may be called: what the input recognizes as a name, in lower case.
var commandName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

// URLGuard checks an address before a command is saved with it (outbound.Client.Allowed). Where it leads is checked
// again by every call.
type URLGuard interface {
	Allowed(address *url.URL) error
}

// commandSettings are what the installation decides about custom commands.
type commandSettings struct {
	guard URLGuard
	// enabled is false where the installation switched outbound integrations off.
	enabled bool
	// builtin says whether a name belongs to a built-in command.
	builtin func(name string) bool
}

// CustomCommands sets how the addresses of commands are checked, whether the installation runs them and which names
// the built-in commands take. Until it is called, every address is checked for its form only, no command runs and
// no name is taken.
func (s *Service) CustomCommands(guard URLGuard, enabled bool, builtin func(name string) bool) {
	s.commands = commandSettings{guard: guard, enabled: enabled, builtin: builtin}
}

func (c commandSettings) isBuiltin(name string) bool {
	return c.builtin != nil && c.builtin(name)
}

// commandsChanged tells the members of a space that its own commands changed, so that the input loads them again.
func commandsChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	outbox.Emit(events.ToSpace(spaceID), openapi.SpaceChangedEvent{Type: openapi.CommandsChanged, SpaceId: spaceID})
}

// CommandUsage is the invocation of a command as the input shows it: the name with its slash and the hint.
func CommandUsage(name, hint string) string {
	if hint == "" {
		return "/" + name
	}
	return "/" + name + " " + hint
}

// commandRow is what the queries for one command and for the list of a space have in common.
type commandRow struct {
	ID          uuid.UUID
	Name        string
	Description string
	UsageHint   string
	Url         string
	Mentions    bool
	MemberID    uuid.UUID
	CreatedBy   uuid.UUID
	CreatedAt   time.Time
	Version     int32
	BotActive   bool
}

// disabledReason says why a command is neither offered nor run, nil if it is.
func (c commandSettings) disabledReason(row commandRow) *openapi.CustomCommandDisabledReason {
	var reason openapi.CustomCommandDisabledReason
	switch {
	case c.isBuiltin(row.Name):
		reason = openapi.CustomCommandDisabledReasonBuiltinName
	case !row.BotActive:
		reason = openapi.CustomCommandDisabledReasonBotRemoved
	case !c.enabled:
		reason = openapi.CustomCommandDisabledReasonIntegrationsOff
	default:
		return nil
	}
	return &reason
}

// commandViews shows commands with their bot and who created them.
func (s *Service) commandViews(ctx context.Context, scope *tenant.Scope, rows []commandRow) ([]openapi.CustomCommand, error) {
	views := make([]openapi.CustomCommand, 0, len(rows))
	var ids []uuid.UUID
	for _, row := range rows {
		ids = append(ids, row.MemberID, row.CreatedBy)
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		views = append(views, openapi.CustomCommand{
			Id:             row.ID,
			Etag:           etag.Of(row.Version),
			Name:           row.Name,
			Usage:          CommandUsage(row.Name, row.UsageHint),
			UsageHint:      row.UsageHint,
			Description:    row.Description,
			Url:            row.Url,
			Mentions:       row.Mentions,
			Bot:            refs[row.MemberID],
			CreatedBy:      refs[row.CreatedBy],
			CreatedAt:      row.CreatedAt,
			DisabledReason: s.commands.disabledReason(row),
		})
	}
	return views, nil
}

// commandView shows one command of the space; one that does not exist is not_found.
func (s *Service) commandView(ctx context.Context, scope *tenant.Scope, commandID uuid.UUID) (openapi.CustomCommand, error) {
	row, err := scope.Queries.GetCustomCommand(ctx, dbgen.GetCustomCommandParams{SpaceID: scope.Space.ID, ID: commandID})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.CustomCommand{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.CustomCommand{}, fmt.Errorf("load command: %w", err)
	}
	views, err := s.commandViews(ctx, scope, []commandRow{commandRow(row)})
	if err != nil {
		return openapi.CustomCommand{}, err
	}
	return views[0], nil
}

// ListCustomCommands returns the commands of a space by name, the disabled ones included, for whoever may manage
// bots.
func (s *Service) ListCustomCommands(ctx context.Context, actor Actor, spaceID uuid.UUID) (openapi.CustomCommandList, error) {
	list := openapi.CustomCommandList{Items: []openapi.CustomCommand{}}
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		rows, err := scope.Queries.ListCustomCommands(ctx, dbgen.ListCustomCommandsParams{SpaceID: spaceID, MaxRows: MaxCustomCommandsPerSpace})
		if err != nil {
			return fmt.Errorf("list commands: %w", err)
		}
		found := make([]commandRow, 0, len(rows))
		for _, row := range rows {
			found = append(found, commandRow(row))
		}
		list.Items, err = s.commandViews(ctx, scope, found)
		return err
	})
	return list, err
}

// GetCustomCommand returns one command of a space, without its secret.
func (s *Service) GetCustomCommand(ctx context.Context, actor Actor, spaceID, commandID uuid.UUID) (openapi.CustomCommand, error) {
	var view openapi.CustomCommand
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		var err error
		view, err = s.commandView(ctx, scope, commandID)
		return err
	})
	return view, err
}

// commandName checks the name of a command: in lower case, of the characters a name may have, and none a built-in
// command takes.
func (c commandSettings) commandName(fields *validate.Fields, raw string) string {
	name := strings.ToLower(fields.Line("name", raw, 1, MaxCommandNameLength))
	switch {
	case name == "":
	case !commandName.MatchString(name):
		fields.Add("name", apierror.FieldInvalid)
	case c.isBuiltin(name):
		fields.Add("name", apierror.FieldReserved)
	}
	return name
}

// commandURL checks the address of a command (integrationURL).
func (c commandSettings) commandURL(fields *validate.Fields, raw string) string {
	return integrationURL(fields, c.guard, raw, MaxCommandURLLength)
}

// integrationURL checks the address of a system of the space that the server calls, a command's or an event
// subscription's: absolute, http or https, without credentials or fragment, and one the guard of the installation may
// call, as far as the address tells. Where a name leads is checked by every call.
func integrationURL(fields *validate.Fields, guard URLGuard, raw string, maxLength int) string {
	value := fields.Line("url", raw, 1, maxLength)
	if value == "" {
		return value
	}
	address, err := url.Parse(value)
	if err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.Host == "" || address.User != nil || address.Fragment != "" {
		fields.Add("url", apierror.FieldInvalid)
		return value
	}
	if guard != nil && guard.Allowed(address) != nil {
		fields.Add("url", apierror.FieldNotAllowed)
	}
	return value
}

// isUniqueViolation reports whether err is the database refusing a second row with the same unique key.
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// nameTaken is command_name_taken if another command of the space has the name.
func nameTaken(ctx context.Context, scope *tenant.Scope, commandID uuid.UUID, name string) error {
	taken, err := scope.Queries.CustomCommandNameTaken(ctx, dbgen.CustomCommandNameTakenParams{SpaceID: scope.Space.ID, Name: name, ID: commandID})
	if err != nil {
		return fmt.Errorf("check name of command: %w", err)
	}
	if taken {
		return apierror.CommandNameTaken()
	}
	return nil
}

// recordCommand notes in the audit log what happened to a command, with its bot as the target and never its address.
func recordCommand(ctx context.Context, scope *tenant.Scope, action string, commandID, botID uuid.UUID, name string, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	data["command"] = commandID.String()
	data["name"] = name
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID, Data: data,
	})
}

// CreateCustomCommand defines a command of the space that answers as an existing bot or as one created with it. The
// secret is in the answer and nowhere else; the database keeps it sealed.
func (s *Service) CreateCustomCommand(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.CustomCommandCreate) (openapi.CreatedCustomCommand, error) {
	fields := &validate.Fields{}
	name := s.commands.commandName(fields, body.Name)
	var usageHint, description string
	if body.UsageHint != nil {
		usageHint = fields.Line("usageHint", *body.UsageHint, 0, MaxCommandUsageLength)
	}
	if body.Description != nil {
		description = fields.Line("description", *body.Description, 0, MaxCommandDescriptionLength)
	}
	address := s.commands.commandURL(fields, body.Url)
	var botName, botDescription string
	switch {
	case body.Bot != nil && body.BotId != nil:
		fields.Add("bot", apierror.FieldNotAllowed)
	case body.Bot == nil && body.BotId == nil:
		fields.Add("botId", apierror.FieldRequired)
	case body.Bot != nil:
		botName = fields.Line("bot.name", body.Bot.Name, 1, validate.MaxNameLength)
		if body.Bot.Description != nil {
			botDescription = fields.Line("bot.description", *body.Bot.Description, 0, MaxBotDescriptionLength)
		}
	}
	if err := fields.Err(); err != nil {
		return openapi.CreatedCustomCommand{}, err
	}
	mentions := body.Mentions != nil && *body.Mentions
	commandID, err := uuid.NewV7()
	if err != nil {
		return openapi.CreatedCustomCommand{}, err
	}
	botID := uuid.Nil
	if body.BotId != nil {
		botID = *body.BotId
	} else if botID, err = uuid.NewV7(); err != nil {
		return openapi.CreatedCustomCommand{}, err
	}
	signingSecret := secret.RandomString(32)
	sealed := s.box.Seal(commandSecretPurpose, []byte(signingSecret))

	var created openapi.CreatedCustomCommand
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space, then the bot (AGENTS.md); under the lock of the space the count holds.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		count, err := scope.Queries.CountCustomCommands(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count commands: %w", err)
		}
		if count >= MaxCustomCommandsPerSpace {
			return apierror.LimitReached("a space has at most 100 commands")
		}
		if err := nameTaken(ctx, scope, commandID, name); err != nil {
			return err
		}
		if body.Bot != nil {
			err = addBot(ctx, scope, botID, botName, botDescription)
		} else {
			_, err = lockedBot(ctx, scope, botID)
		}
		if err != nil {
			return err
		}
		err = scope.Queries.CreateCustomCommand(ctx, dbgen.CreateCustomCommandParams{
			SpaceID: spaceID, ID: commandID, Name: name, Description: description, UsageHint: usageHint, Url: address,
			Mentions: mentions, MemberID: botID, Secret: sealed, CreatedBy: scope.Member.ID,
		})
		if isUniqueViolation(err) {
			return apierror.CommandNameTaken()
		}
		if err != nil {
			return fmt.Errorf("create command: %w", err)
		}
		if err := recordCommand(ctx, scope, audit.CommandCreated, commandID, botID, name, nil); err != nil {
			return err
		}
		commandsChanged(scope.Outbox, spaceID)
		view, err := s.commandView(ctx, scope, commandID)
		created = openapi.CreatedCustomCommand{Command: view, Secret: signingSecret}
		return err
	})
	return created, err
}

// UpdateCustomCommand changes name, description, usage, address and mentions of a command, based on the state the
// caller has read. Its bot and its secret stay.
func (s *Service) UpdateCustomCommand(ctx context.Context, actor Actor, spaceID, commandID uuid.UUID, ifMatch *string, body openapi.CustomCommandUpdate) (openapi.CustomCommand, error) {
	fields := &validate.Fields{}
	var name, usageHint, description, address *string
	if body.Name != nil {
		value := s.commands.commandName(fields, *body.Name)
		name = &value
	}
	if body.UsageHint != nil {
		value := fields.Line("usageHint", *body.UsageHint, 0, MaxCommandUsageLength)
		usageHint = &value
	}
	if body.Description != nil {
		value := fields.Line("description", *body.Description, 0, MaxCommandDescriptionLength)
		description = &value
	}
	if body.Url != nil {
		value := s.commands.commandURL(fields, *body.Url)
		address = &value
	}
	if err := fields.Err(); err != nil {
		return openapi.CustomCommand{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.CustomCommand{}, err
	}

	var view openapi.CustomCommand
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		locked, err := scope.Queries.LockCustomCommand(ctx, dbgen.LockCustomCommandParams{SpaceID: spaceID, ID: commandID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock command: %w", err)
		}
		if locked.Version != version {
			return apierror.PreconditionFailed()
		}
		current, err := scope.Queries.GetCustomCommand(ctx, dbgen.GetCustomCommandParams{SpaceID: spaceID, ID: commandID})
		if err != nil {
			return fmt.Errorf("load command: %w", err)
		}
		next := dbgen.UpdateCustomCommandParams{
			SpaceID: spaceID, ID: commandID, Name: current.Name, Description: current.Description,
			UsageHint: current.UsageHint, Url: current.Url, Mentions: current.Mentions,
		}
		var changed []string
		change := func(field string, value *string, target *string) {
			if value != nil && *value != *target {
				*target = *value
				changed = append(changed, field)
			}
		}
		change("name", name, &next.Name)
		change("usageHint", usageHint, &next.UsageHint)
		change("description", description, &next.Description)
		change("url", address, &next.Url)
		if body.Mentions != nil && *body.Mentions != next.Mentions {
			next.Mentions = *body.Mentions
			changed = append(changed, "mentions")
		}
		if len(changed) > 0 {
			if next.Name != current.Name {
				if err := nameTaken(ctx, scope, commandID, next.Name); err != nil {
					return err
				}
			}
			err := scope.Queries.UpdateCustomCommand(ctx, next)
			if isUniqueViolation(err) {
				return apierror.CommandNameTaken()
			}
			if err != nil {
				return fmt.Errorf("update command: %w", err)
			}
			if err := recordCommand(ctx, scope, audit.CommandUpdated, commandID, current.MemberID, next.Name, map[string]any{"changed": changed}); err != nil {
				return err
			}
			commandsChanged(scope.Outbox, spaceID)
		}
		view, err = s.commandView(ctx, scope, commandID)
		return err
	})
	return view, err
}

// RemoveCustomCommand removes a command; the answer addresses of its calls go with it. Its bot and what it posted
// stay.
func (s *Service) RemoveCustomCommand(ctx context.Context, actor Actor, spaceID, commandID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := scope.Queries.LockCustomCommand(ctx, dbgen.LockCustomCommandParams{SpaceID: spaceID, ID: commandID}); errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		} else if err != nil {
			return fmt.Errorf("lock command: %w", err)
		}
		current, err := scope.Queries.GetCustomCommand(ctx, dbgen.GetCustomCommandParams{SpaceID: spaceID, ID: commandID})
		if err != nil {
			return fmt.Errorf("load command: %w", err)
		}
		if err := scope.Queries.DeleteCustomCommand(ctx, dbgen.DeleteCustomCommandParams{SpaceID: spaceID, ID: commandID}); err != nil {
			return fmt.Errorf("remove command: %w", err)
		}
		if err := recordCommand(ctx, scope, audit.CommandRemoved, commandID, current.MemberID, current.Name, nil); err != nil {
			return err
		}
		commandsChanged(scope.Outbox, spaceID)
		return nil
	})
}

// botCommandsChanged tells the space that the commands answering as a bot changed with it: its name, or its removal.
// A bot without commands changes no list of commands.
func botCommandsChanged(ctx context.Context, scope *tenant.Scope, botID uuid.UUID) error {
	count, err := scope.Queries.CountCustomCommandsOfBot(ctx, dbgen.CountCustomCommandsOfBotParams{SpaceID: scope.Space.ID, MemberID: botID})
	if err != nil {
		return fmt.Errorf("count commands of bot: %w", err)
	}
	if count > 0 {
		commandsChanged(scope.Outbox, scope.Space.ID)
	}
	return nil
}

// OfferedCommand is a custom command as the input of every member offers it.
type OfferedCommand struct {
	Name        string
	Usage       string
	Description string
	Mentions    bool
	Bot         openapi.MemberRef
}

// OfferedCommands returns the commands of a space that run, by name, for every member: none where the installation
// switched outbound integrations off, and none that a built-in command took or whose bot was removed. A guest is
// offered none: what the space has built for itself is not theirs to see or to run (docs/specification.md 3.3).
func (s *Service) OfferedCommands(ctx context.Context, actor Actor, spaceID uuid.UUID) ([]OfferedCommand, error) {
	var offered []OfferedCommand
	if !s.commands.enabled {
		return offered, nil
	}
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		offered = nil
		if !scope.Member.SeesWholeSpace() {
			return nil
		}
		rows, err := scope.Queries.ListCustomCommands(ctx, dbgen.ListCustomCommandsParams{SpaceID: spaceID, MaxRows: MaxCustomCommandsPerSpace})
		if err != nil {
			return fmt.Errorf("list commands: %w", err)
		}
		var running []commandRow
		var bots []uuid.UUID
		for _, row := range rows {
			if s.commands.disabledReason(commandRow(row)) == nil {
				running = append(running, commandRow(row))
				bots = append(bots, row.MemberID)
			}
		}
		refs, err := chat.MemberRefs(ctx, scope, bots)
		if err != nil {
			return err
		}
		for _, row := range running {
			offered = append(offered, OfferedCommand{
				Name: row.Name, Usage: CommandUsage(row.Name, row.UsageHint), Description: row.Description,
				Mentions: row.Mentions, Bot: refs[row.MemberID],
			})
		}
		return nil
	})
	return offered, err
}

// CommandCall is a custom command about to be called for a member: what the call needs, the secret opened. Only
// PrepareCommandCall makes one.
type CommandCall struct {
	ID       uuid.UUID
	Name     string
	URL      *url.URL
	Mentions bool
	// Secret signs the call.
	Secret []byte
	// Member is who runs the command, by ID and name in the space.
	MemberID   uuid.UUID
	MemberName string
	// ResponseURL is where the command's service answers later, until ResponseExpiresAt.
	ResponseURL       string
	ResponseExpiresAt time.Time

	spaceID        uuid.UUID
	conversationID uuid.UUID
	threadRootID   *uuid.UUID
	botID          uuid.UUID
}

// PrepareCommandCall finds the custom command a name calls in a conversation and gets its call ready: the acting
// member must be able to write there, as for sending. It creates the address for later answers, bound to the
// conversation, the thread and the member. A name no running command has is unknown_command, like any other.
func (s *Service) PrepareCommandCall(ctx context.Context, actor Actor, spaceID, conversationID uuid.UUID, threadRootID *uuid.UUID, name string) (CommandCall, error) {
	if !s.commands.enabled || s.commands.isBuiltin(name) {
		return CommandCall{}, apierror.UnknownCommand()
	}
	responseID, err := uuid.NewV7()
	if err != nil {
		return CommandCall{}, err
	}
	responseSecret, responseHash := secret.NewToken()
	expires := s.now().Add(CommandResponseValidity)
	var call CommandCall
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Who cannot see the conversation learns nothing about commands either.
		if err := chat.CheckVisible(ctx, scope, conversationID); err != nil {
			return err
		}
		// For a guest the commands of the space do not exist: the name is as unknown as any other.
		if !scope.Member.SeesWholeSpace() {
			return apierror.UnknownCommand()
		}
		row, err := scope.Queries.CustomCommandByName(ctx, dbgen.CustomCommandByNameParams{SpaceID: spaceID, Name: name})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.UnknownCommand()
		}
		if err != nil {
			return fmt.Errorf("find command: %w", err)
		}
		if err := chat.CheckWritable(ctx, scope, conversationID, threadRootID); err != nil {
			return err
		}
		opened, err := s.box.Open(commandSecretPurpose, row.Secret)
		if errors.Is(err, secret.ErrInvalid) {
			// Sealed with a key the installation dropped since (docs/operations.md): only creating the command anew
			// helps, and whoever ran it should hear that it failed, not that the server did.
			return apierror.CommandFailed("the secret of the command can no longer be read; it has to be created again")
		}
		if err != nil {
			return fmt.Errorf("open secret of command: %w", err)
		}
		address, err := url.Parse(row.Url)
		if err != nil {
			return fmt.Errorf("address of command: %w", err)
		}
		refs, err := chat.MemberRefs(ctx, scope, []uuid.UUID{scope.Member.ID})
		if err != nil {
			return err
		}
		err = scope.Queries.CreateCommandResponse(ctx, dbgen.CreateCommandResponseParams{
			SpaceID: spaceID, ID: responseID, CommandID: row.ID, ConversationID: conversationID, ThreadRootID: threadRootID,
			MemberID: scope.Member.ID, AccountID: scope.Member.AccountID, SecretHash: responseHash,
			UsesLeft: CommandResponseUses, ExpiresAt: expires,
		})
		if err != nil {
			return fmt.Errorf("create answer address: %w", err)
		}
		call = CommandCall{
			ID: row.ID, Name: row.Name, URL: address, Mentions: row.Mentions, Secret: opened,
			MemberID: scope.Member.ID, MemberName: refs[scope.Member.ID].Name,
			ResponseURL: s.public.CommandResponse(responseID.String(), responseSecret), ResponseExpiresAt: expires,
			spaceID: spaceID, conversationID: conversationID, threadRootID: threadRootID, botID: row.MemberID,
		}
		return nil
	})
	return call, err
}

// commandClientID is the client ID of the message a call answers with: the same call of the same member again finds
// the message posted first.
func commandClientID(call CommandCall, clientID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(call.ID, append(call.MemberID[:], clientID[:]...))
}

// PostCommandAnswer posts what a command's service answered at once as a message, as the command's bot, with the
// checks of sending as the member who ran it (chat.SendForCommand). A command removed, or whose bot was removed,
// while its system answered posts nothing (not_found).
func (s *Service) PostCommandAnswer(ctx context.Context, actor Actor, call CommandCall, clientID uuid.UUID, text string) (openapi.Message, error) {
	var message openapi.Message
	err := s.tenants.InSpace(ctx, actor.Principal(), call.spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Whoever has become a guest while the system answered can no longer run the space's own commands: its
		// answer is not posted in their name (docs/specification.md 3.3).
		if !scope.Member.SeesWholeSpace() {
			return apierror.UnknownCommand()
		}
		botID, err := scope.Queries.CustomCommandBot(ctx, dbgen.CustomCommandBotParams{SpaceID: call.spaceID, ID: call.ID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && botID != call.botID) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("find command again: %w", err)
		}
		message, err = s.channels.SendForCommand(ctx, scope, call.conversationID, call.botID, chat.Post{
			ClientID: commandClientID(call, clientID), Body: text, ThreadRootID: call.threadRootID,
		}, false)
		return err
	})
	return message, err
}

// CommandResponse is the answer address of a call whose secret a request presented (VerifyCommandResponse). Only
// VerifyCommandResponse makes one.
type CommandResponse struct {
	id        uuid.UUID
	spaceID   uuid.UUID
	accountID uuid.UUID
}

// VerifyCommandResponse returns the answer address a request names, if the secret it presents is the address's. An
// unknown address, a wrong secret, one that ran out or is used up, and one whose command, bot, member,
// conversation or space is gone are all not_found, alike. The secret is compared in constant time.
func (s *Service) VerifyCommandResponse(ctx context.Context, responseID, presented string) (CommandResponse, error) {
	id, parseErr := uuid.Parse(responseID)
	hash, wellFormed := secret.HashToken(presented)
	if !wellFormed {
		hash = noSecret
	}
	stored := noSecret
	var row dbgen.CommandResponseOfRow
	found := false
	if parseErr == nil {
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			stored, found = noSecret, false
			var err error
			row, err = queries.CommandResponseOf(ctx, id)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("look up answer address: %w", err)
			}
			found = true
			stored = row.SecretHash
			return nil
		})
		if err != nil {
			return CommandResponse{}, err
		}
	}
	matches := subtle.ConstantTimeCompare(hash, stored) == 1
	if !found || !wellFormed || !matches {
		return CommandResponse{}, apierror.NotFound()
	}
	return CommandResponse{id: row.ID, spaceID: row.SpaceID, accountID: row.AccountID}, nil
}

// PostCommandFollowUp posts a later answer of a command's service through a verified answer address: as the
// command's bot, into the conversation and thread the command ran in, with the checks of sending as the member who
// ran it, as of now. It takes one use of the address in the same transaction, so a post that is refused costs none.
func (s *Service) PostCommandFollowUp(ctx context.Context, response CommandResponse, body openapi.CustomCommandFollowUp) (openapi.CustomCommandFollowUpPosted, error) {
	fields := &validate.Fields{}
	text := fields.Text("text", body.Text, 1, chat.MaxMessageLength)
	if body.ResponseType != nil && *body.ResponseType != openapi.CustomCommandFollowUpResponseTypeInChannel {
		fields.Add("responseType", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.CustomCommandFollowUpPosted{}, err
	}
	clientID, err := uuid.NewV7()
	if err != nil {
		return openapi.CustomCommandFollowUpPosted{}, err
	}
	var posted openapi.CustomCommandFollowUpPosted
	err = s.tenants.InSpace(ctx, tenant.Person(response.accountID), response.spaceID, tenant.Live, func(scope *tenant.Scope) error {
		target, err := scope.Queries.UseCommandResponse(ctx, dbgen.UseCommandResponseParams{SpaceID: scope.Space.ID, ID: response.id})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("use answer address: %w", err)
		}
		// The address belongs to the membership the command ran in, not to a later one of the same person. Whoever
		// has become a guest since can no longer run the space's own commands, nor post as one of them: the
		// address is as gone for them as the command (docs/specification.md 3.3).
		if target.MemberID != scope.Member.ID || !scope.Member.SeesWholeSpace() {
			return apierror.NotFound()
		}
		message, err := s.channels.SendForCommand(ctx, scope, target.ConversationID, target.BotID, chat.Post{
			ClientID: clientID, Body: text, ThreadRootID: target.ThreadRootID,
		}, true)
		if err != nil {
			return hookRefusal(err)
		}
		posted = openapi.CustomCommandFollowUpPosted{Id: message.Id, Permalink: message.Permalink}
		return nil
	})
	return posted, err
}
