package spaces

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Bots are members of a space without an account, and their tokens let a script or a service act as them
// through the API (docs/specification.md 3.22). Whoever may manage bots (authz.ManageBots) creates, changes
// and removes them and their tokens; every other member sees a bot in the member list, marked as one.

// Limits of bots and tokens. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in
// step. They are counted exactly, under the lock of the space.
const (
	MaxBotsPerSpace         = 50
	MaxBotDescriptionLength = 250
	MaxTokensPerBot         = 10
	MaxTokenNameLength      = 80

	// maxTokensListed bounds the list of a bot's tokens: at most MaxTokensPerBot count at a time, and the
	// expired ones that nobody has revoked yet follow behind the newest.
	maxTokensListed = 100
)

// scopeOrder is the order in which a token's scopes are stored and shown: that of the API description.
var scopeOrder = []openapi.Scope{
	openapi.SpacesRead, openapi.MembersRead, openapi.ConversationsRead, openapi.ConversationsWrite,
	openapi.MessagesRead, openapi.MessagesWrite, openapi.ReactionsWrite, openapi.PinsWrite, openapi.FilesRead,
	openapi.FilesWrite,
}

// botRow is what the queries for one bot and for a page of them have in common.
type botRow struct {
	ID          uuid.UUID
	Name        string
	Description string
	// AvatarID is the bot's picture: its picture as a member of the space, the only one it has.
	AvatarID  *uuid.UUID
	Version   int32
	CreatedAt time.Time
}

func botView(spaceID uuid.UUID, row botRow) openapi.Bot {
	view := openapi.Bot{
		Id:          row.ID,
		Etag:        etag.Of(row.Version),
		Name:        row.Name,
		Description: row.Description,
		CreatedAt:   row.CreatedAt,
	}
	if row.AvatarID != nil {
		address := urls.MemberAvatar(spaceID.String(), row.ID.String(), row.AvatarID.String())
		view.AvatarUrl = &address
	}
	return view
}

// loadBot returns a bot that has not been removed; anything else is not_found.
func loadBot(ctx context.Context, queries *dbgen.Queries, spaceID, botID uuid.UUID) (botRow, error) {
	row, err := queries.GetBot(ctx, dbgen.GetBotParams{SpaceID: spaceID, MemberID: botID})
	if errors.Is(err, pgx.ErrNoRows) {
		return botRow{}, apierror.NotFound()
	}
	if err != nil {
		return botRow{}, fmt.Errorf("load bot: %w", err)
	}
	return botRow{ID: row.ID, Name: row.Name, Description: row.Description, AvatarID: row.AvatarID, Version: row.Version, CreatedAt: row.CreatedAt}, nil
}

// mayManageBots refuses whoever may not manage the bots of the space. It comes before anything is looked up,
// so that the answer says nothing about which bots there are.
func mayManageBots(scope *tenant.Scope) error {
	if !scope.Member.Can(authz.ManageBots, scope.Settings()) {
		return apierror.Forbidden()
	}
	return nil
}

// lockBot takes the lock of the space, checks the right to manage bots as of the lock and locks the bot. A
// member that is no bot, or a bot that was removed, is not_found.
func lockBot(ctx context.Context, scope *tenant.Scope, botID uuid.UUID) (dbgen.LockMemberRow, error) {
	if err := scope.Lock(ctx); err != nil {
		return dbgen.LockMemberRow{}, err
	}
	if err := mayManageBots(scope); err != nil {
		return dbgen.LockMemberRow{}, err
	}
	return lockedBot(ctx, scope, botID)
}

// lockedBot is lockBot for a caller that holds the lock of the space and has checked the right.
func lockedBot(ctx context.Context, scope *tenant.Scope, botID uuid.UUID) (dbgen.LockMemberRow, error) {
	target, err := lockedMember(ctx, scope, botID)
	if err != nil {
		return dbgen.LockMemberRow{}, err
	}
	if target.Kind != kindBot {
		return dbgen.LockMemberRow{}, apierror.NotFound()
	}
	return target, nil
}

type botCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// ListBots returns a page of the bots of a space that have not been removed, by name.
func (s *Service) ListBots(ctx context.Context, actor Actor, spaceID uuid.UUID, cursor *string, limit *int) (openapi.BotList, error) {
	var list openapi.BotList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position botCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.BotList{Items: []openapi.Bot{}}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		rows, err := scope.Queries.ListBots(ctx, dbgen.ListBotsParams{
			SpaceID: spaceID, AfterName: position.Name, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list bots: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, botView(spaceID, botRow{
				ID: row.ID, Name: row.Name, Description: row.Description, AvatarID: row.AvatarID,
				Version: row.Version, CreatedAt: row.CreatedAt,
			}))
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(botCursor{Name: last.SortName, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// GetBot returns a bot that has not been removed.
func (s *Service) GetBot(ctx context.Context, actor Actor, spaceID, botID uuid.UUID) (openapi.Bot, error) {
	var view openapi.Bot
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		row, err := loadBot(ctx, scope.Queries, spaceID, botID)
		view = botView(spaceID, row)
		return err
	})
	return view, err
}

// CreateBot adds a bot to the space: a member without an account, with the role Member, in no channel.
// Whoever may add members to a channel adds it where it is to act.
func (s *Service) CreateBot(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.BotCreate) (openapi.Bot, error) {
	fields := &validate.Fields{}
	name := fields.Line("name", body.Name, 1, validate.MaxNameLength)
	description := ""
	if body.Description != nil {
		description = fields.Line("description", *body.Description, 0, MaxBotDescriptionLength)
	}
	if err := fields.Err(); err != nil {
		return openapi.Bot{}, err
	}
	botID, err := uuid.NewV7()
	if err != nil {
		return openapi.Bot{}, err
	}

	var view openapi.Bot
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if err := addBot(ctx, scope, botID, name, description); err != nil {
			return err
		}
		row, err := loadBot(ctx, scope.Queries, spaceID, botID)
		view = botView(spaceID, row)
		return err
	})
	return view, err
}

// addBot creates a bot with a name and a description that have been checked: the membership without an account and
// what only a bot has. The caller holds the lock of the space and has checked the right to manage bots.
func addBot(ctx context.Context, scope *tenant.Scope, botID uuid.UUID, name, description string) error {
	spaceID := scope.Space.ID
	count, err := scope.Queries.CountBots(ctx, spaceID)
	if err != nil {
		return fmt.Errorf("count bots: %w", err)
	}
	if count >= MaxBotsPerSpace {
		return apierror.LimitReached("a space has at most 50 bots")
	}
	if err := scope.Queries.CreateBotMembership(ctx, dbgen.CreateBotMembershipParams{SpaceID: spaceID, ID: botID, Name: name}); err != nil {
		return fmt.Errorf("create membership of bot: %w", err)
	}
	if err := scope.Queries.CreateBot(ctx, dbgen.CreateBotParams{SpaceID: spaceID, MemberID: botID, Description: description}); err != nil {
		return fmt.Errorf("create bot: %w", err)
	}
	err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
		Action: audit.BotCreated, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID,
	})
	if err != nil {
		return err
	}
	return membersChanged(ctx, scope.Queries, scope.Outbox, spaceID, botID)
}

// UpdateBot changes name and description of a bot, based on the state the caller has read.
func (s *Service) UpdateBot(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, ifMatch *string, body openapi.BotUpdate) (openapi.Bot, error) {
	fields := &validate.Fields{}
	var name, description *string
	if body.Name != nil {
		value := fields.Line("name", *body.Name, 1, validate.MaxNameLength)
		name = &value
	}
	if body.Description != nil {
		value := fields.Line("description", *body.Description, 0, MaxBotDescriptionLength)
		description = &value
	}
	if err := fields.Err(); err != nil {
		return openapi.Bot{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Bot{}, err
	}

	var view openapi.Bot
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		current, err := loadBot(ctx, scope.Queries, spaceID, botID)
		if err != nil {
			return err
		}
		if current.Version != version {
			return apierror.PreconditionFailed()
		}
		next := current
		var changed []string
		if name != nil && *name != current.Name {
			next.Name = *name
			changed = append(changed, "name")
		}
		if description != nil && *description != current.Description {
			next.Description = *description
			changed = append(changed, "description")
		}
		if len(changed) == 0 {
			view = botView(spaceID, current)
			return nil
		}
		if next.Name != current.Name {
			err := scope.Queries.UpdateMembership(ctx, dbgen.UpdateMembershipParams{
				SpaceID: spaceID, ID: botID, Role: string(authz.RoleMember), Status: statusActive, DisplayName: next.Name,
			})
			if err != nil {
				return fmt.Errorf("rename bot: %w", err)
			}
		}
		if err := scope.Queries.UpdateBot(ctx, dbgen.UpdateBotParams{SpaceID: spaceID, MemberID: botID, Description: next.Description}); err != nil {
			return fmt.Errorf("update bot: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.BotUpdated, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID,
			Data: map[string]any{"changed": changed},
		})
		if err != nil {
			return err
		}
		if err := membersChanged(ctx, scope.Queries, scope.Outbox, spaceID, botID); err != nil {
			return err
		}
		// Whoever shows the bot next to its messages shows its new name (docs/specification.md 5.8), and so does
		// the input next to the commands that answer as it.
		if next.Name != current.Name {
			if err := s.memberUpdated(ctx, scope, botID, false); err != nil {
				return err
			}
			if err := botCommandsChanged(ctx, scope, botID); err != nil {
				return err
			}
		}
		row, err := loadBot(ctx, scope.Queries, spaceID, botID)
		view = botView(spaceID, row)
		return err
	})
	return view, err
}

// RemoveBot ends the membership of a bot like that of a person who is removed: it leaves its channels and
// stays the author of what it wrote. Its tokens end in the same transaction, and with them the connections
// opened with them.
func (s *Service) RemoveBot(ctx context.Context, actor Actor, spaceID, botID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		// The channels come before the member, as everywhere (AGENTS.md).
		change := chat.Change{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox, SpaceID: spaceID, Actor: scope.Member.ID}
		if err := s.channels.MemberLeaving(ctx, change, botID); err != nil {
			return err
		}
		target, err := lockedBot(ctx, scope, botID)
		if err != nil {
			return err
		}
		current, err := loadBot(ctx, scope.Queries, spaceID, botID)
		if err != nil {
			return err
		}
		// The guests who share a channel with the bot hear that it is gone; who they are is read before it goes.
		noted, err := noteGuests(ctx, scope.Queries, scope.Outbox, spaceID, botID)
		if err != nil {
			return err
		}
		// Its picture belongs to the membership, as a person's own one in the space does (forgetMemberAvatar).
		if err := forgetMemberAvatar(ctx, scope, target); err != nil {
			return err
		}
		err = scope.Queries.UpdateMembership(ctx, dbgen.UpdateMembershipParams{
			SpaceID: spaceID, ID: botID, Role: string(authz.RoleMember), Status: statusRemoved, DisplayName: current.Name,
		})
		if err != nil {
			return fmt.Errorf("remove bot: %w", err)
		}
		revoked, err := scope.Queries.RevokeTokensOfBot(ctx, dbgen.RevokeTokensOfBotParams{SpaceID: spaceID, MemberID: botID})
		if err != nil {
			return fmt.Errorf("revoke tokens of bot: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.BotRemoved, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID,
			Data: map[string]any{"revokedTokens": len(revoked)},
		})
		if err != nil {
			return err
		}
		// First what closes the connections of the bot: nothing its leaving causes is for it any more.
		for _, tokenID := range revoked {
			tokenEnded(scope.Outbox, tokenID)
		}
		if err := s.channels.MemberLeft(ctx, change, botID); err != nil {
			return err
		}
		// Somebody may have put the bot into a group, so that mentioning the group reaches it.
		if err := leaveGroups(ctx, scope, botID); err != nil {
			return err
		}
		// Its event subscriptions go with it, and their calls that wait (docs/specification.md 3.26). They come after
		// everything else that is locked here.
		if err := scope.Queries.DeleteEventSubscriptionsOfBot(ctx, dbgen.DeleteEventSubscriptionsOfBotParams{SpaceID: spaceID, MemberID: botID}); err != nil {
			return fmt.Errorf("remove event subscriptions of bot: %w", err)
		}
		noted.tell()
		// Its picture went with the membership: whoever shows it shows its initials.
		if target.AvatarID != nil {
			noted.show(botID)
		}
		// The commands that answer as it no longer run (docs/specification.md 3.10).
		return botCommandsChanged(ctx, scope, botID)
	})
}

// tokenEnded tells realtime that a token no longer counts; it closes the connections opened with it.
func tokenEnded(outbox *tenant.Outbox, tokenID uuid.UUID) {
	outbox.Emit(events.TokenEnded(tokenID), nil)
}

// noteBotPicture says at the bot which picture counts, nil for none, and lets change store or remove the
// picture itself. A bot lives in one space only: its picture is the one it has as a member there, in the
// table of the members' pictures, and whoever manages bots sets it instead of the member itself
// (noteMemberAvatar).
func (s *Service) noteBotPicture(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, picture *uuid.UUID, change func(*tenant.Scope) error) (openapi.Bot, error) {
	var view openapi.Bot
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		current, err := loadBot(ctx, scope.Queries, spaceID, botID)
		if err != nil {
			return err
		}
		if picture == nil && current.AvatarID == nil {
			view = botView(spaceID, current)
			return nil
		}
		if err := scope.Queries.NoteMemberAvatar(ctx, dbgen.NoteMemberAvatarParams{SpaceID: spaceID, ID: botID, AvatarID: picture}); err != nil {
			return fmt.Errorf("note picture of bot: %w", err)
		}
		if err := change(scope); err != nil {
			return err
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.BotUpdated, Actor: scope.Member.ID, TargetType: audit.TargetMember, Target: botID,
			Data: map[string]any{"changed": []string{"picture"}},
		})
		if err != nil {
			return err
		}
		// The list of the bots shows the picture, and so does whatever shows the bot as a member.
		if err := membersChanged(ctx, scope.Queries, scope.Outbox, spaceID, botID); err != nil {
			return err
		}
		if err := s.memberUpdated(ctx, scope, botID, false); err != nil {
			return err
		}
		row, err := loadBot(ctx, scope.Queries, spaceID, botID)
		view = botView(spaceID, row)
		return err
	})
	return view, err
}

// SetBotPicture makes the uploaded image the picture of a bot. The server writes it anew, as an avatar.
func (s *Service) SetBotPicture(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, upload []byte) (openapi.Bot, error) {
	err := s.mayStorePicture(ctx, actor, spaceID, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		_, err := loadBot(ctx, scope.Queries, spaceID, botID)
		return err
	})
	if err != nil {
		return openapi.Bot{}, err
	}
	picture, err := pictures.New(ctx, upload)
	if err != nil {
		return openapi.Bot{}, err
	}
	return s.noteBotPicture(ctx, actor, spaceID, botID, &picture.ID, func(scope *tenant.Scope) error {
		err := scope.Queries.SetMemberAvatar(ctx, dbgen.SetMemberAvatarParams{
			SpaceID: spaceID, MemberID: botID, ID: picture.ID, MediaType: picture.ContentType, Data: picture.Data,
		})
		if err != nil {
			return fmt.Errorf("store picture of bot: %w", err)
		}
		return nil
	})
}

// RemoveBotPicture takes the picture of a bot away: its initials show again.
func (s *Service) RemoveBotPicture(ctx context.Context, actor Actor, spaceID, botID uuid.UUID) (openapi.Bot, error) {
	return s.noteBotPicture(ctx, actor, spaceID, botID, nil, func(scope *tenant.Scope) error {
		if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: spaceID, MemberID: botID}); err != nil {
			return fmt.Errorf("remove picture of bot: %w", err)
		}
		return nil
	})
}

func tokenView(id uuid.UUID, name string, scopes []string, createdAt time.Time, expiresAt, lastUsedAt *time.Time) openapi.BotToken {
	view := openapi.BotToken{Id: id, Name: name, Scopes: make([]openapi.Scope, 0, len(scopes)), CreatedAt: createdAt, ExpiresAt: expiresAt, LastUsedAt: lastUsedAt}
	for _, scope := range scopes {
		view.Scopes = append(view.Scopes, openapi.Scope(scope))
	}
	return view
}

// ListBotTokens returns the tokens of a bot that are not revoked, the valid ones first, each the newest first.
func (s *Service) ListBotTokens(ctx context.Context, actor Actor, spaceID, botID uuid.UUID) (openapi.BotTokenList, error) {
	var list openapi.BotTokenList
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.BotTokenList{Items: []openapi.BotToken{}}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListBotTokens(ctx, dbgen.ListBotTokensParams{SpaceID: spaceID, MemberID: botID, MaxRows: maxTokensListed})
		if err != nil {
			return fmt.Errorf("list tokens of bot: %w", err)
		}
		for _, row := range rows {
			list.Items = append(list.Items, tokenView(row.ID, row.Name, row.Scopes, row.CreatedAt, row.ExpiresAt, row.LastUsedAt))
		}
		return nil
	})
	return list, err
}

// GetBotToken returns a token of a bot that is not revoked, without its secret.
func (s *Service) GetBotToken(ctx context.Context, actor Actor, spaceID, botID, tokenID uuid.UUID) (openapi.BotToken, error) {
	var view openapi.BotToken
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageBots(scope); err != nil {
			return err
		}
		if _, err := loadBot(ctx, scope.Queries, spaceID, botID); err != nil {
			return err
		}
		row, err := scope.Queries.GetBotToken(ctx, dbgen.GetBotTokenParams{SpaceID: spaceID, MemberID: botID, ID: tokenID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load token: %w", err)
		}
		view = tokenView(row.ID, row.Name, row.Scopes, row.CreatedAt, row.ExpiresAt, row.LastUsedAt)
		return nil
	})
	return view, err
}

// tokenScopes checks the scopes a token is to get and returns them in the order of scopeOrder.
func tokenScopes(fields *validate.Fields, requested []openapi.Scope) []string {
	if len(requested) == 0 {
		fields.Add("scopes", apierror.FieldRequired)
		return nil
	}
	scopes := make([]string, 0, len(requested))
	for _, scope := range scopeOrder {
		if slices.Contains(requested, scope) {
			scopes = append(scopes, string(scope))
		}
	}
	// What is unknown or named twice is refused, not dropped: the token would not be what was asked for.
	if len(scopes) != len(requested) {
		fields.Add("scopes", apierror.FieldInvalid)
	}
	return scopes
}

// CreateBotToken gives a bot a new token. Its secret is in the answer and nowhere else: the database keeps
// only its hash.
func (s *Service) CreateBotToken(ctx context.Context, actor Actor, spaceID, botID uuid.UUID, body openapi.BotTokenCreate) (openapi.CreatedBotToken, error) {
	fields := &validate.Fields{}
	name := fields.Line("name", body.Name, 1, MaxTokenNameLength)
	scopes := tokenScopes(fields, body.Scopes)
	if body.ExpiresAt != nil && !body.ExpiresAt.After(s.now()) {
		fields.Add("expiresAt", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.CreatedBotToken{}, err
	}
	tokenID, err := uuid.NewV7()
	if err != nil {
		return openapi.CreatedBotToken{}, err
	}
	value, hash := secret.NewBotToken()

	var created openapi.CreatedBotToken
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		count, err := scope.Queries.CountValidBotTokens(ctx, dbgen.CountValidBotTokensParams{SpaceID: spaceID, MemberID: botID})
		if err != nil {
			return fmt.Errorf("count tokens of bot: %w", err)
		}
		if count >= MaxTokensPerBot {
			return apierror.LimitReached("a bot has at most 10 valid tokens")
		}
		row, err := scope.Queries.CreateBotToken(ctx, dbgen.CreateBotTokenParams{
			SpaceID: spaceID, ID: tokenID, MemberID: botID, Name: name, TokenHash: hash, Scopes: scopes, ExpiresAt: body.ExpiresAt,
		})
		if err != nil {
			return fmt.Errorf("create token: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.TokenCreated, Actor: scope.Member.ID, TargetType: audit.TargetToken, Target: tokenID,
			Data: map[string]any{"bot": botID.String(), "scopes": scopes},
		})
		if err != nil {
			return err
		}
		created = openapi.CreatedBotToken{
			Token:  tokenView(row.ID, row.Name, row.Scopes, row.CreatedAt, row.ExpiresAt, row.LastUsedAt),
			Secret: value,
		}
		return nil
	})
	return created, err
}

// RevokeBotToken ends a token at once, and with it the connections opened with it.
func (s *Service) RevokeBotToken(ctx context.Context, actor Actor, spaceID, botID, tokenID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := lockBot(ctx, scope, botID); err != nil {
			return err
		}
		revoked, err := scope.Queries.RevokeBotToken(ctx, dbgen.RevokeBotTokenParams{SpaceID: spaceID, MemberID: botID, ID: tokenID})
		if err != nil {
			return fmt.Errorf("revoke token: %w", err)
		}
		if revoked == 0 {
			return apierror.NotFound()
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.TokenRevoked, Actor: scope.Member.ID, TargetType: audit.TargetToken, Target: tokenID,
			Data: map[string]any{"bot": botID.String()},
		})
		if err != nil {
			return err
		}
		tokenEnded(scope.Outbox, tokenID)
		return nil
	})
}

// What a workflow needs of the bots of its space (docs/specification.md 3.25): whoever may manage bots manages
// workflows, and a workflow acts as a bot, an existing one or one created with it. internal/workflows calls these
// in its own transactions; this package never calls it.

// MayManageBots is forbidden unless the acting member may manage the bots of the space.
func MayManageBots(scope *tenant.Scope) error {
	return mayManageBots(scope)
}

// BotFields checks the name and the description of a bot that is created with something else, such as a workflow;
// field names the bot in the body of that request.
func BotFields(fields *validate.Fields, field string, body openapi.BotCreate) (name, description string) {
	name = fields.Line(field+".name", body.Name, 1, validate.MaxNameLength)
	if body.Description != nil {
		description = fields.Line(field+".description", *body.Description, 0, MaxBotDescriptionLength)
	}
	return name, description
}

// AddBot creates a bot with a name and a description that BotFields has checked. The caller holds the lock of the
// space and has checked the right to manage bots.
func AddBot(ctx context.Context, scope *tenant.Scope, botID uuid.UUID, name, description string) error {
	return addBot(ctx, scope, botID, name, description)
}

// LockBot locks a bot of the space that has not been removed; anything else is not_found. The caller holds the
// lock of the space, has checked the right to manage bots and has locked the conversations it needs.
func LockBot(ctx context.Context, scope *tenant.Scope, botID uuid.UUID) error {
	_, err := lockedBot(ctx, scope, botID)
	return err
}
