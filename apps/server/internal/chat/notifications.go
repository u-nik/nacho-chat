package chat

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a message is to a member who is told about it, as the database stores it (openapi.NotificationKind).
const (
	noteDirect  = string(openapi.NotificationKindDirect)
	noteMention = string(openapi.NotificationKindMention)
	noteThread  = string(openapi.NotificationKindThread)
	noteMessage = string(openapi.NotificationKindMessage)
	// noteReminder: the member saved the message and wanted to be reminded of it (docs/specification.md 3.31).
	noteReminder = string(openapi.NotificationKindReminder)
	// noteKeyword: the message says a word the member listens for (keywords.go).
	noteKeyword = string(openapi.NotificationKindKeyword)
)

// DefaultNotificationLevel is what a conversation tells a member who has chosen nothing: everything in a
// direct message, where each message is meant for them, and what mentions them in a channel
// (docs/specification.md 3.14).
func DefaultNotificationLevel(kind openapi.ConversationKind) openapi.NotificationLevel {
	if kind == openapi.ConversationKind(kindDM) || kind == openapi.ConversationKind(kindGroupDM) {
		return openapi.All
	}
	return openapi.Mentions
}

// notificationLevel is the level that holds for a member: the one they chose, otherwise the default.
func notificationLevel(conversation dbgen.Conversation, chosen *string) openapi.NotificationLevel {
	if chosen != nil {
		return openapi.NotificationLevel(*chosen)
	}
	return DefaultNotificationLevel(openapi.ConversationKind(conversation.Kind))
}

// SetNotificationLevel says how much of a conversation the member wants to be told about. Like the read
// state it belongs to the member, not to a device: the other tabs hear of it.
func (s *Service) SetNotificationLevel(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.NotificationLevelUpdate) (openapi.NotificationLevelState, error) {
	if !body.Level.Valid() {
		return openapi.NotificationLevelState{}, invalidField("level", apierror.FieldInvalid)
	}
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, own, err := find(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if own == nil {
			return apierror.Forbidden()
		}
		if notificationLevel(conversation, own.NotificationLevel) == body.Level {
			return nil
		}
		// The default is stored as no choice, so that it stays the default should that ever change.
		var chosen *string
		if body.Level != DefaultNotificationLevel(openapi.ConversationKind(conversation.Kind)) {
			level := string(body.Level)
			chosen = &level
		}
		changed, err := scope.Queries.SetNotificationLevel(ctx, dbgen.SetNotificationLevelParams{
			Level: chosen, SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("set notification level: %w", err)
		}
		if changed == 0 {
			// Left the conversation between the two statements: there is nothing of theirs to set.
			return apierror.NotFound()
		}
		scope.Emit(events.ToMember(spaceID, scope.Member.ID), openapi.ConversationChangedEvent{
			Type: openapi.ConversationChanged, SpaceId: spaceID, ConversationId: conversationID,
		})
		return nil
	})
	return openapi.NotificationLevelState(body), err
}

// notificationCursor is the last entry of a page: notifications are listed by when they came about, not
// by their message. A job tells of an older message after a newer one whenever it gets to it later.
type notificationCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// notificationKinds is how many kinds a list may be filtered by: there are no more.
const notificationKinds = 6

// ListNotifications returns what the account was told about and has not read, across its spaces, the
// latest notification first; with kinds, only those of these kinds. It names messages only; what a
// notification shows comes from GetNotification, in the space of the message.
func (s *Service) ListNotifications(ctx context.Context, accountID uuid.UUID, cursor *string, limit *int, kinds *[]openapi.NotificationKind) (openapi.NotificationRefList, error) {
	var list openapi.NotificationRefList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Empty, not nil: the query takes no array as all kinds.
	only := []string{}
	if kinds != nil {
		if len(*kinds) > notificationKinds {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "kind", Code: apierror.FieldInvalid}})
		}
		for _, kind := range *kinds {
			if !kind.Valid() {
				return list, apierror.InvalidFields([]apierror.FieldError{{Field: "kind", Code: apierror.FieldInvalid}})
			}
			only = append(only, string(kind))
		}
	}
	// Before everything: later than any notification, behind any id.
	position := notificationCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	query := dbgen.ListOwnNotificationsParams{BeforeAt: position.At, BeforeID: position.ID, Kinds: only, MaxRows: int32(size) + 1}
	err = s.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		list = openapi.NotificationRefList{Items: []openapi.NotificationRef{}}
		rows, err := work.Queries.ListOwnNotifications(ctx, query)
		if err != nil {
			return fmt.Errorf("list notifications: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, openapi.NotificationRef{
				SpaceId: row.SpaceID, ConversationId: row.ConversationID, MessageId: row.MessageID,
				Kind: openapi.NotificationKind(row.Kind), CreatedAt: row.CreatedAt,
			})
		}
		if more {
			last := rows[len(rows)-1]
			list.NextCursor, err = page.Encode(notificationCursor{At: last.CreatedAt, ID: last.MessageID})
		}
		return err
	})
	return list, err
}

// GetNotification returns what the notification about a message shows to the member who was told about
// it: who wrote where, with their picture, and the beginning of the text; and up to where marking it as
// read sets the read state. For anybody else there is none, nor for a message
// that is deleted or a conversation the member has left. language is what the browser prefers; it applies
// unless the account has chosen one.
func (s *Service) GetNotification(ctx context.Context, who tenant.Principal, spaceID, messageID uuid.UUID, language string) (openapi.Notification, error) {
	var result openapi.Notification
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		note, err := scope.Queries.GetNotification(ctx, dbgen.GetNotificationParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, MessageID: messageID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load notification: %w", err)
		}
		result, err = s.notificationView(ctx, scope, who, messageID, note, language)
		return err
	})
	return result, err
}

// GetReminderNotification is GetNotification for the reminder of a saved message: there is one while the reminder is due.
func (s *Service) GetReminderNotification(ctx context.Context, who tenant.Principal, spaceID, messageID uuid.UUID, language string) (openapi.Notification, error) {
	var result openapi.Notification
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		note, err := scope.Queries.GetReminderNotification(ctx, dbgen.GetReminderNotificationParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, MessageID: messageID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load reminder: %w", err)
		}
		result, err = s.notificationView(ctx, scope, who, messageID, dbgen.GetNotificationRow(note), language)
		return err
	})
	return result, err
}

// notificationView writes what a stored notification of the acting member shows, for GetNotification.
func (s *Service) notificationView(ctx context.Context, scope *tenant.Scope, who tenant.Principal, messageID uuid.UUID, note dbgen.GetNotificationRow, language string) (openapi.Notification, error) {
	var result openapi.Notification
	spaceID := scope.Space.ID
	conversation, own, err := find(ctx, scope, note.ConversationID)
	if err != nil {
		return result, err
	}
	if own == nil {
		return result, apierror.NotFound()
	}
	message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversation.ID, ID: messageID})
	if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
		return result, apierror.NotFound()
	}
	if err != nil {
		return result, fmt.Errorf("load message of notification: %w", err)
	}
	shown, err := s.show(ctx, scope, message)
	if err != nil {
		return result, err
	}
	channels, err := channelNames(ctx, scope, said(shown).Body)
	if err != nil {
		return result, err
	}
	// A bot has no notifications, so none ever reaches this; it has no account either.
	if who.IsBot() {
		return result, apierror.NotFound()
	}
	account, err := scope.Queries.GetAccount(ctx, who.AccountID)
	if err != nil {
		return result, fmt.Errorf("load language of account: %w", err)
	}
	reads := locale.Resolve(account.Locale, language)
	place := ""
	if conversation.Name != nil {
		place = "#" + *conversation.Name
	}
	title := notificationTitle(reads, note.ThreadRootID != nil, shown.Author.Name, place, scope.Space.Name)
	switch note.Kind {
	case noteReminder:
		title = reminderTitle(reads, title)
	case noteKeyword:
		title = keywordTitle(reads, title, note.Keyword)
	}
	title = priorityTitle(reads, title, shown.Priority)
	result = openapi.Notification{
		SpaceId:        spaceID,
		ConversationId: conversation.ID,
		MessageId:      messageID,
		Kind:           openapi.NotificationKind(note.Kind),
		Title:          title,
		Body:           notificationBody(reads, shown, channels),
		Permalink:      shown.Permalink,
		AvatarUrl:      shown.Author.AvatarUrl,
		Seq:            note.Seq,
		ThreadRootId:   note.ThreadRootID,
		CreatedAt:      note.CreatedAt,
	}
	// The entry of a call that still runs offers to join it, or to watch the screen it began with.
	if shown.Call != nil && shown.Call.EndedAt == nil {
		result.CallId = &shown.Call.Id
		result.CallStartedWith = shown.Call.StartedWith
	}
	return result, nil
}

// channelNames returns the names of the channels a text refers to, as far as the acting member may know
// them: a private channel of others stays a reference without a name, and so does every channel a guest
// does not belong to.
func channelNames(ctx context.Context, scope *tenant.Scope, body string) (map[uuid.UUID]string, error) {
	var ids []uuid.UUID
	for _, match := range channelToken.FindAllStringSubmatch(body, MaxMentionsPerMessage) {
		if id, err := uuid.Parse(match[1]); err == nil {
			ids = append(ids, id)
		}
	}
	return ChannelNames(ctx, scope, ids)
}
