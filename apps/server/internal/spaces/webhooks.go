package spaces

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Incoming webhooks (docs/specification.md 3.23) post into one channel as one bot, with one HTTP call and no client
// code. Whoever may manage bots creates one in a channel they may add others to; it posts as an existing bot or one
// created with it, and that bot joins the channel. Its address holds a secret that is shown once; the database
// keeps the hash. A call is checked against it in constant time and then sent through the entry point of sending a
// message, as the bot. Taking the bot out of the channel, removing the bot or deleting the channel stops the
// webhook; revoking it ends it for good.

// Limits of webhooks. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	// MaxWebhooksPerChannel counts the webhooks of a channel that are not revoked, under the lock of the channel.
	MaxWebhooksPerChannel = 10
	// MaxIdempotencyKeyLength bounds the header Idempotency-Key of a call.
	MaxIdempotencyKeyLength = 255

	// maxWebhooksListed bounds the list of a channel: at most MaxWebhooksPerChannel count at a time, and the
	// revoked ones follow behind them.
	maxWebhooksListed = 100
)

// webhookRow is what the queries for one webhook and for the list of a channel have in common.
type webhookRow struct {
	ID             uuid.UUID
	ConversationID uuid.UUID
	MemberID       uuid.UUID
	MentionChannel bool
	CreatedBy      uuid.UUID
	CreatedAt      time.Time
	ReissuedAt     *time.Time
	RevokedAt      *time.Time
	BotInChannel   bool
	ChannelOpen    bool
}

// webhookViews shows webhooks with their bot and who created them.
func webhookViews(ctx context.Context, scope *tenant.Scope, rows []webhookRow) ([]openapi.IncomingWebhook, error) {
	views := make([]openapi.IncomingWebhook, 0, len(rows))
	var ids []uuid.UUID
	for _, row := range rows {
		ids = append(ids, row.MemberID, row.CreatedBy)
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		bot := refs[row.MemberID]
		views = append(views, openapi.IncomingWebhook{
			Id:             row.ID,
			ConversationId: row.ConversationID,
			Bot:            bot,
			CreatedBy:      refs[row.CreatedBy],
			MentionChannel: row.MentionChannel,
			Active:         row.RevokedAt == nil && row.BotInChannel && row.ChannelOpen && bot.Status == openapi.MemberStatusActive,
			CreatedAt:      row.CreatedAt,
			ReissuedAt:     row.ReissuedAt,
			RevokedAt:      row.RevokedAt,
		})
	}
	return views, nil
}

// webhookView shows one webhook of the channel, revoked or not; another channel's is not_found.
func webhookView(ctx context.Context, scope *tenant.Scope, conversationID, webhookID uuid.UUID) (openapi.IncomingWebhook, error) {
	row, err := scope.Queries.GetIncomingWebhook(ctx, dbgen.GetIncomingWebhookParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, ID: webhookID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return openapi.IncomingWebhook{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.IncomingWebhook{}, fmt.Errorf("load webhook: %w", err)
	}
	views, err := webhookViews(ctx, scope, []webhookRow{webhookRow(row)})
	if err != nil {
		return openapi.IncomingWebhook{}, err
	}
	return views[0], nil
}

// mayManageWebhooks is not_found for a conversation the acting member does not see, and forbidden unless they may
// manage bots: whoever manages the webhooks of a channel hands out what posts as a bot.
func mayManageWebhooks(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) error {
	if err := chat.CheckVisible(ctx, scope, conversationID); err != nil {
		return err
	}
	return mayManageBots(scope)
}

// ListWebhooks returns the webhooks of a channel: those not revoked first, then the revoked ones, each the newest
// first.
func (s *Service) ListWebhooks(ctx context.Context, actor Actor, spaceID, conversationID uuid.UUID) (openapi.IncomingWebhookList, error) {
	list := openapi.IncomingWebhookList{Items: []openapi.IncomingWebhook{}}
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageWebhooks(ctx, scope, conversationID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListIncomingWebhooks(ctx, dbgen.ListIncomingWebhooksParams{
			SpaceID: spaceID, ConversationID: conversationID, MaxRows: maxWebhooksListed,
		})
		if err != nil {
			return fmt.Errorf("list webhooks: %w", err)
		}
		found := make([]webhookRow, 0, len(rows))
		for _, row := range rows {
			found = append(found, webhookRow(row))
		}
		list.Items, err = webhookViews(ctx, scope, found)
		return err
	})
	return list, err
}

// GetWebhook returns one webhook of a channel, without its address.
func (s *Service) GetWebhook(ctx context.Context, actor Actor, spaceID, conversationID, webhookID uuid.UUID) (openapi.IncomingWebhook, error) {
	var view openapi.IncomingWebhook
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := mayManageWebhooks(ctx, scope, conversationID); err != nil {
			return err
		}
		var err error
		view, err = webhookView(ctx, scope, conversationID, webhookID)
		return err
	})
	return view, err
}

// CreateWebhook gives a channel a webhook that posts as an existing bot or as one created with it, and puts the bot
// into the channel. The address with its secret is in the answer and nowhere else.
func (s *Service) CreateWebhook(ctx context.Context, actor Actor, spaceID, conversationID uuid.UUID, body openapi.IncomingWebhookCreate) (openapi.CreatedIncomingWebhook, error) {
	fields := &validate.Fields{}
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
		return openapi.CreatedIncomingWebhook{}, err
	}
	mentionChannel := body.MentionChannel != nil && *body.MentionChannel
	webhookID, err := uuid.NewV7()
	if err != nil {
		return openapi.CreatedIncomingWebhook{}, err
	}
	botID := uuid.Nil
	if body.BotId != nil {
		botID = *body.BotId
	} else if botID, err = uuid.NewV7(); err != nil {
		return openapi.CreatedIncomingWebhook{}, err
	}
	value, hash := secret.NewToken()

	var created openapi.CreatedIncomingWebhook
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space, the channel, then the bot (AGENTS.md): the bot joins the channel.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		channel, err := chat.LockWebhookChannel(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if err := mayManageBots(scope); err != nil {
			return err
		}
		// Only whoever may address everybody at once lets a webhook do it.
		if mentionChannel && !scope.Member.Can(authz.MentionChannel, scope.Settings()) {
			return apierror.Forbidden()
		}
		if err := channel.Open(); err != nil {
			return err
		}
		count, err := scope.Queries.CountActiveIncomingWebhooks(ctx, dbgen.CountActiveIncomingWebhooksParams{
			SpaceID: spaceID, ConversationID: conversationID,
		})
		if err != nil {
			return fmt.Errorf("count webhooks: %w", err)
		}
		if count >= MaxWebhooksPerChannel {
			return apierror.LimitReached("a channel has at most 10 webhooks")
		}
		if body.Bot != nil {
			err = addBot(ctx, scope, botID, botName, botDescription)
		} else {
			_, err = lockedBot(ctx, scope, botID)
		}
		if err != nil {
			return err
		}
		if err := chat.LetBotIn(ctx, scope, channel, botID); err != nil {
			return err
		}
		err = scope.Queries.CreateIncomingWebhook(ctx, dbgen.CreateIncomingWebhookParams{
			SpaceID: spaceID, ID: webhookID, ConversationID: conversationID, MemberID: botID, SecretHash: hash,
			MentionChannel: mentionChannel, CreatedBy: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("create webhook: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action: audit.WebhookCreated, Actor: scope.Member.ID, TargetType: audit.TargetConversation, Target: conversationID,
			Data: map[string]any{"webhook": webhookID.String(), "bot": botID.String(), "mentionChannel": mentionChannel},
		})
		if err != nil {
			return err
		}
		view, err := webhookView(ctx, scope, conversationID, webhookID)
		created = openapi.CreatedIncomingWebhook{Webhook: view, Url: s.public.Hook(webhookID.String(), value)}
		return err
	})
	return created, err
}

// lockWebhook takes the lock of the space, checks that the acting member may manage the webhooks of the channel as
// of the lock, and locks the webhook. It reports whether the webhook is revoked.
func lockWebhook(ctx context.Context, scope *tenant.Scope, conversationID, webhookID uuid.UUID) (bool, error) {
	if err := scope.Lock(ctx); err != nil {
		return false, err
	}
	if err := mayManageWebhooks(ctx, scope, conversationID); err != nil {
		return false, err
	}
	row, err := scope.Queries.LockIncomingWebhook(ctx, dbgen.LockIncomingWebhookParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, ID: webhookID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, apierror.NotFound()
	}
	if err != nil {
		return false, fmt.Errorf("lock webhook: %w", err)
	}
	return row.RevokedAt != nil, nil
}

// RevokeWebhook ends a webhook for good: its address no longer posts. It stays in the list of the channel, marked
// as revoked; revoking it again changes nothing.
func (s *Service) RevokeWebhook(ctx context.Context, actor Actor, spaceID, conversationID, webhookID uuid.UUID) (openapi.IncomingWebhook, error) {
	var view openapi.IncomingWebhook
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		revoked, err := lockWebhook(ctx, scope, conversationID, webhookID)
		if err != nil {
			return err
		}
		if !revoked {
			if err := scope.Queries.RevokeIncomingWebhook(ctx, dbgen.RevokeIncomingWebhookParams{SpaceID: spaceID, ID: webhookID}); err != nil {
				return fmt.Errorf("revoke webhook: %w", err)
			}
			if err := s.recordWebhook(ctx, scope, audit.WebhookRevoked, conversationID, webhookID); err != nil {
				return err
			}
		}
		view, err = webhookView(ctx, scope, conversationID, webhookID)
		return err
	})
	return view, err
}

// ReissueWebhook gives a webhook a new address with a new secret; the previous address no longer posts. The new
// address is in the answer and nowhere else.
func (s *Service) ReissueWebhook(ctx context.Context, actor Actor, spaceID, conversationID, webhookID uuid.UUID) (openapi.CreatedIncomingWebhook, error) {
	value, hash := secret.NewToken()
	var created openapi.CreatedIncomingWebhook
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		revoked, err := lockWebhook(ctx, scope, conversationID, webhookID)
		if err != nil {
			return err
		}
		if revoked {
			return apierror.WebhookRevoked()
		}
		err = scope.Queries.ReissueIncomingWebhook(ctx, dbgen.ReissueIncomingWebhookParams{SpaceID: spaceID, ID: webhookID, SecretHash: hash})
		if err != nil {
			return fmt.Errorf("reissue webhook: %w", err)
		}
		if err := s.recordWebhook(ctx, scope, audit.WebhookReissued, conversationID, webhookID); err != nil {
			return err
		}
		view, err := webhookView(ctx, scope, conversationID, webhookID)
		created = openapi.CreatedIncomingWebhook{Webhook: view, Url: s.public.Hook(webhookID.String(), value)}
		return err
	})
	return created, err
}

// recordWebhook notes in the audit log what happened to a webhook, with its bot, never its address.
func (s *Service) recordWebhook(ctx context.Context, scope *tenant.Scope, action string, conversationID, webhookID uuid.UUID) error {
	row, err := scope.Queries.GetIncomingWebhook(ctx, dbgen.GetIncomingWebhookParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, ID: webhookID,
	})
	if err != nil {
		return fmt.Errorf("load webhook: %w", err)
	}
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetConversation, Target: conversationID,
		Data: map[string]any{"webhook": webhookID.String(), "bot": row.MemberID.String()},
	})
}

// Hook is an incoming webhook whose address a call presented, its secret checked (VerifyHook). Only VerifyHook
// makes one.
type Hook struct {
	id             uuid.UUID
	spaceID        uuid.UUID
	conversationID uuid.UUID
	botID          uuid.UUID
	mentionChannel bool
}

// ID is the webhook's; the rate limit of its calls counts by it.
func (h Hook) ID() uuid.UUID {
	return h.id
}

// noSecret stands in for the hash of a secret where there is none to compare with: the comparison then takes as
// long as with one.
var noSecret = make([]byte, sha256.Size)

// VerifyHook returns the webhook an address names, if the secret it presents is the webhook's. An unknown webhook,
// a wrong secret, a revoked webhook and one whose bot, channel or space is gone are all not_found, alike: the answer
// tells nobody which webhooks there are. The secret is compared in constant time.
func (s *Service) VerifyHook(ctx context.Context, webhookID, presented string) (Hook, error) {
	id, parseErr := uuid.Parse(webhookID)
	hash, wellFormed := secret.HashToken(presented)
	if !wellFormed {
		hash = noSecret
	}
	stored := noSecret
	var row dbgen.IncomingWebhookOfRow
	found := false
	if parseErr == nil {
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			row, err = queries.IncomingWebhookOf(ctx, id)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("look up webhook: %w", err)
			}
			found = true
			stored = row.SecretHash
			return nil
		})
		if err != nil {
			return Hook{}, err
		}
	}
	matches := subtle.ConstantTimeCompare(hash, stored) == 1
	if !found || !wellFormed || !matches {
		return Hook{}, apierror.NotFound()
	}
	return Hook{id: row.ID, spaceID: row.SpaceID, conversationID: row.ConversationID, botID: row.MemberID, mentionChannel: row.MentionChannel}, nil
}

// HookPost is what a call of an incoming webhook brings: the body, and the header Idempotency-Key, nil without one.
type HookPost struct {
	Body           openapi.IncomingWebhookPost
	IdempotencyKey *string
}

// idempotencyKey checks the header Idempotency-Key: 1 to MaxIdempotencyKeyLength visible ASCII characters.
func idempotencyKey(key string) bool {
	if key == "" || len(key) > MaxIdempotencyKeyLength {
		return false
	}
	for i := range len(key) {
		if key[i] < '!' || key[i] > '~' {
			return false
		}
	}
	return true
}

// hookClientID is the client ID of a message posted through a webhook. With an Idempotency-Key it follows from the
// webhook and the key, so that the same key again finds the message the first call posted; without one, every call
// posts anew. Two webhooks of the same bot keep their keys apart.
func hookClientID(webhookID uuid.UUID, key *string) (uuid.UUID, error) {
	if key == nil {
		return uuid.NewV7()
	}
	return uuid.NewSHA1(webhookID, []byte(*key)), nil
}

// PostThroughHook posts a message through a verified webhook, as its bot, through the entry point of sending a
// message: with every check of sending and the webhook's own permission for @channel and @here. A call that comes
// again with the same Idempotency-Key returns the message of the first. A webhook whose bot is no longer in the
// channel is not_found, like one that does not exist.
func (s *Service) PostThroughHook(ctx context.Context, hook Hook, post HookPost) (openapi.IncomingWebhookPosted, error) {
	fields := &validate.Fields{}
	text := fields.Text("text", post.Body.Text, 1, chat.MaxMessageLength)
	var label chat.Label
	if post.Body.Username != nil {
		name := fields.Line("username", *post.Body.Username, 1, validate.MaxNameLength)
		label.Name = &name
	}
	if post.Body.IconEmoji != nil {
		emoji := fields.Emoji("iconEmoji", *post.Body.IconEmoji)
		if emoji == "" {
			fields.Add("iconEmoji", apierror.FieldRequired)
		}
		label.Emoji = &emoji
	}
	if err := fields.Err(); err != nil {
		return openapi.IncomingWebhookPosted{}, err
	}
	if post.IdempotencyKey != nil && !idempotencyKey(*post.IdempotencyKey) {
		return openapi.IncomingWebhookPosted{}, apierror.InvalidRequest("Idempotency-Key takes 1 to 255 visible ASCII characters")
	}
	clientID, err := hookClientID(hook.id, post.IdempotencyKey)
	if err != nil {
		return openapi.IncomingWebhookPosted{}, err
	}
	message := chat.Post{ClientID: clientID, Body: text, MentionChannel: &hook.mentionChannel}
	if label.Name != nil || label.Emoji != nil {
		message.Label = &label
	}
	sent, _, err := s.channels.Send(ctx, tenant.Bot(hook.botID), hook.spaceID, hook.conversationID, message)
	if err != nil {
		return openapi.IncomingWebhookPosted{}, hookRefusal(err)
	}
	return openapi.IncomingWebhookPosted{Id: sent.Id, Permalink: sent.Permalink}, nil
}

// hookRefusal names a refusal of sending in the terms of a webhook: its text is the field text, not body.
func hookRefusal(err error) error {
	var refused *apierror.Error
	if !errors.As(err, &refused) || len(refused.Fields) == 0 {
		return err
	}
	fields := make([]apierror.FieldError, 0, len(refused.Fields))
	for _, field := range refused.Fields {
		if field.Field == "body" {
			field.Field = "text"
		}
		fields = append(fields, field)
	}
	return apierror.InvalidFields(fields)
}
