package chat

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// validChannelName reports whether value is made of what a channel name is made of: lowercase letters,
// letters of scripts that know no case, digits and the hyphen, with at least one of them not a hyphen.
func validChannelName(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	named := false
	for _, r := range value {
		switch {
		case r == '-':
		case unicode.Is(unicode.Ll, r), unicode.Is(unicode.Lo, r), unicode.Is(unicode.Nd, r):
			named = true
		default:
			return false
		}
	}
	return named
}

// checkChannelName checks the name of a channel and returns it without surrounding space. Nothing is
// rewritten: a name in upper case is refused, not lowered, so that what is stored is what was sent.
func checkChannelName(fields *validate.Fields, field, value string) string {
	value = strings.TrimSpace(value)
	switch {
	case value == "":
		fields.Add(field, apierror.FieldRequired)
	case utf8.RuneCountInString(value) > MaxChannelNameLength:
		fields.Add(field, apierror.FieldTooLong)
	case !validChannelName(value):
		fields.Add(field, apierror.FieldInvalid)
	}
	return value
}

// CheckHandle checks the handle of a user group and returns it without surrounding space: a handle follows the
// rules of a channel name (docs/specification.md 3.21).
func CheckHandle(fields *validate.Fields, field, value string) string {
	return checkChannelName(fields, field, value)
}

type conversationCursor struct {
	ID uuid.UUID `json:"i"`
}

// ListConversations returns a page of the conversations the member belongs to: channels and direct
// messages, each with the read state.
func (s *Service) ListConversations(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, cursor *string, limit *int) (openapi.ConversationList, error) {
	var list openapi.ConversationList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position conversationCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ConversationList{Items: []openapi.Conversation{}}
		rows, err := scope.Queries.ListConversationsOfMember(ctx, dbgen.ListConversationsOfMemberParams{
			SpaceID:  spaceID,
			MemberID: scope.Member.ID,
			AfterID:  position.ID,
			MaxRows:  int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list conversations: %w", err)
		}
		rows, more := page.Next(rows, size)
		conversations := make([]dbgen.Conversation, 0, len(rows))
		for _, row := range rows {
			conversations = append(conversations, row.Conversation)
		}
		participants, err := participantsOf(ctx, scope.Queries, spaceID, conversations)
		if err != nil {
			return err
		}
		ids := make([]uuid.UUID, 0, len(rows))
		for _, row := range rows {
			ids = append(ids, row.Conversation.ID)
		}
		mentions, err := mentionCounts(ctx, scope.Queries, spaceID, scope.Member.ID, ids)
		if err != nil {
			return err
		}
		guests, err := guestCounts(ctx, scope.Queries, spaceID, ids)
		if err != nil {
			return err
		}
		pins, err := pinCounts(ctx, scope.Queries, spaceID, ids)
		if err != nil {
			return err
		}
		for _, row := range rows {
			own := dbgen.GetConversationMemberRow{
				LastReadSeq: row.LastReadSeq, JoinedAt: row.JoinedAt, NotificationLevel: row.NotificationLevel, MayPost: row.MayPost, Favorite: row.Favorite,
			}
			id := row.Conversation.ID
			list.Items = append(list.Items, conversationView(scope.Member, row.Conversation, &own, participants[id], mentions[id], pins[id], guests[id]))
		}
		if err := annotateShared(ctx, scope.Queries, spaceID, list.Items); err != nil {
			return err
		}
		if err := annotateCalls(ctx, scope.Queries, spaceID, list.Items); err != nil {
			return err
		}
		if err := annotateSeen(ctx, scope, list.Items); err != nil {
			return err
		}
		if more {
			if list.NextCursor, err = page.Encode(conversationCursor{ID: rows[len(rows)-1].Conversation.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

type channelCursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// ListChannels returns a page of the public channels of a space by name, for browsing: also archived
// ones and those the member has not joined. query narrows the list to names that contain it, ids to those
// channels: whoever reads references to channels learns this way, in one call, which of them they can see.
// A private channel is missing from the answer like one that does not exist (docs/specification.md 3.5). A
// bot and a guest have no such directory: they get only the channels they belong to (3.3, 3.22).
func (s *Service) ListChannels(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, cursor *string, limit *int, query *string, ids *[]uuid.UUID) (openapi.ConversationList, error) {
	var list openapi.ConversationList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	only := []uuid.UUID{}
	if ids != nil {
		// As many as a page holds: more would be a list that pages by what the client asked for.
		if len(*ids) > page.MaxLimit {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "id", Code: apierror.FieldInvalid}})
		}
		only = *ids
	}
	var position channelCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	search := ""
	if query != nil {
		// Checked before the case is folded: folding turns bytes that are no text into a character that is.
		if !utf8.ValidString(*query) || strings.ContainsRune(*query, 0) || utf8.RuneCountInString(*query) > MaxChannelNameLength {
			return list, apierror.InvalidFields([]apierror.FieldError{{Field: "query", Code: apierror.FieldInvalid}})
		}
		// Names are lower case; whoever searches need not think of it.
		search = strings.ToLower(strings.TrimSpace(*query))
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ConversationList{Items: []openapi.Conversation{}}
		rows, err := scope.Queries.ListPublicChannels(ctx, dbgen.ListPublicChannelsParams{
			SpaceID:    spaceID,
			MemberID:   scope.Member.ID,
			Search:     search,
			ChannelIds: only,
			// A bot sees only the channels it belongs to (visible).
			JoinedOnly: !scope.Member.BrowsesChannels(),
			AfterName:  position.Name,
			AfterID:    position.ID,
			MaxRows:    int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list channels: %w", err)
		}
		rows, more := page.Next(rows, size)
		ids := make([]uuid.UUID, 0, len(rows))
		joined := make([]uuid.UUID, 0, len(rows))
		for _, row := range rows {
			ids = append(ids, row.Conversation.ID)
			if row.JoinedAt != nil {
				joined = append(joined, row.Conversation.ID)
			}
		}
		mentions, err := mentionCounts(ctx, scope.Queries, spaceID, scope.Member.ID, ids)
		if err != nil {
			return err
		}
		guests, err := guestCounts(ctx, scope.Queries, spaceID, ids)
		if err != nil {
			return err
		}
		// Only members see the pins of a channel.
		pins, err := pinCounts(ctx, scope.Queries, spaceID, joined)
		if err != nil {
			return err
		}
		for _, row := range rows {
			var own *dbgen.GetConversationMemberRow
			if row.LastReadSeq != nil && row.JoinedAt != nil && row.MayPost != nil && row.Favorite != nil {
				own = &dbgen.GetConversationMemberRow{
					LastReadSeq: *row.LastReadSeq, JoinedAt: *row.JoinedAt, NotificationLevel: row.NotificationLevel, MayPost: *row.MayPost,
					Favorite: *row.Favorite,
				}
			}
			id := row.Conversation.ID
			list.Items = append(list.Items, conversationView(scope.Member, row.Conversation, own, nil, mentions[id], pins[id], guests[id]))
		}
		if err := annotateShared(ctx, scope.Queries, spaceID, list.Items); err != nil {
			return err
		}
		if err := annotateCalls(ctx, scope.Queries, spaceID, list.Items); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1].Conversation
			if list.NextCursor, err = page.Encode(channelCursor{Name: *last.Name, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// GetConversation returns a conversation the member can see.
func (s *Service) GetConversation(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) (openapi.Conversation, error) {
	var result openapi.Conversation
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, own, err := find(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		result, err = view(ctx, scope, conversation, own)
		return err
	})
	return result, err
}

// ChannelByName returns the channel of that name as the acting member sees it. A private channel is there
// only for its members; whoever is not one gets the answer for a name nobody has.
func (s *Service) ChannelByName(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, name string) (openapi.Conversation, error) {
	var result openapi.Conversation
	// Checked before the case is folded: folding turns bytes that are no text into a character that is.
	if !utf8.ValidString(name) || utf8.RuneCountInString(name) > MaxChannelNameLength {
		return result, apierror.NotFound()
	}
	// Names are lower case; whoever types one need not think of it.
	name = strings.ToLower(strings.TrimSpace(name))
	if !validChannelName(name) {
		return result, apierror.NotFound()
	}
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := scope.Queries.GetChannelByName(ctx, dbgen.GetChannelByNameParams{SpaceID: spaceID, Name: name})
		own, err := visible(ctx, scope, conversation, err)
		if err != nil {
			return err
		}
		result, err = view(ctx, scope, conversation, own)
		return err
	})
	return result, err
}

// addMember puts a member into a conversation, with everything said so far as read. It reports whether
// they were added; somebody who belongs to it already stays as they are. The caller holds the lock of the
// space, and conversation is what it has read under that lock.
func addMember(ctx context.Context, queries *dbgen.Queries, conversation *dbgen.Conversation, memberID uuid.UUID) (bool, error) {
	added, err := queries.AddConversationMember(ctx, dbgen.AddConversationMemberParams{
		SpaceID:        conversation.SpaceID,
		ConversationID: conversation.ID,
		MemberID:       memberID,
		LastReadSeq:    conversation.LastSeq,
	})
	if err != nil {
		return false, fmt.Errorf("add member to conversation: %w", err)
	}
	if added == 0 {
		return false, nil
	}
	if err := countMembers(ctx, queries, conversation, 1); err != nil {
		return false, err
	}
	return true, nil
}

// countMembers keeps the number of members a conversation shows in step with its rows.
func countMembers(ctx context.Context, queries *dbgen.Queries, conversation *dbgen.Conversation, delta int32) error {
	err := queries.AdjustConversationMemberCount(ctx, dbgen.AdjustConversationMemberCountParams{
		SpaceID: conversation.SpaceID, ID: conversation.ID, Delta: delta,
	})
	if err != nil {
		return fmt.Errorf("count members of conversation: %w", err)
	}
	conversation.MemberCount += delta
	return nil
}

func recordChannel(ctx context.Context, scope *tenant.Scope, action string, conversationID uuid.UUID, data map[string]any) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     action,
		Actor:      scope.Member.ID,
		TargetType: audit.TargetConversation,
		Target:     conversationID,
		Data:       data,
	})
}

// CreateChannel makes a channel and its creator the first member.
func (s *Service) CreateChannel(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, body openapi.ChannelCreate) (openapi.Conversation, error) {
	fields := &validate.Fields{}
	name := checkChannelName(fields, "name", body.Name)
	topic, description := "", ""
	if body.Topic != nil {
		topic = fields.Line("topic", *body.Topic, 0, MaxChannelTopicLength)
	}
	if body.Description != nil {
		description = fields.Text("description", *body.Description, 0, MaxChannelDescriptionLength)
	}
	if err := fields.Err(); err != nil {
		return openapi.Conversation{}, err
	}
	kind := kindPublic
	if body.Private != nil && *body.Private {
		kind = kindPrivate
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.Conversation{}, err
	}

	var result openapi.Conversation
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.CreateChannels) {
			return apierror.Forbidden()
		}
		// Exact: The lock on the space lines up every channel that is created.
		channels, err := scope.Queries.CountChannels(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count channels: %w", err)
		}
		if channels >= MaxChannelsPerSpace {
			return apierror.LimitReached("a space can have at most 1000 channels")
		}
		conversation, err := scope.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{
			SpaceID:     spaceID,
			ID:          id,
			Kind:        kind,
			Name:        &name,
			Topic:       topic,
			Description: description,
			CreatedBy:   &scope.Member.ID,
		})
		if nameTaken(err) {
			return apierror.ChannelNameTaken()
		}
		if err != nil {
			return fmt.Errorf("create channel: %w", err)
		}
		if _, err := addMember(ctx, scope.Queries, &conversation, scope.Member.ID); err != nil {
			return err
		}
		if err := recordChannel(ctx, scope, audit.ChannelCreated, id, map[string]any{"kind": kind}); err != nil {
			return err
		}
		own, err := membershipOf(ctx, scope.Queries, spaceID, id, scope.Member.ID)
		if err != nil {
			return err
		}
		if err := conversationChanged(ctx, scope.Queries, scope.Outbox, conversation, false); err != nil {
			return err
		}
		conversationsChanged(scope.Outbox, spaceID, scope.Member.ID)
		result = conversationView(scope.Member, conversation, own, nil, 0, 0, 0)
		return nil
	})
	return result, err
}

// channelUpdate is what a request wants changed, after the checks that need no database.
type channelUpdate struct {
	name, topic, description *string
	private, main            bool
	archived, standard       *bool
	addExistingMembers       bool
	// restricted lets only certain people post, threads closes the threads to everybody else as well.
	restricted, threads *bool
}

func readChannelUpdate(body openapi.ConversationUpdate) (channelUpdate, error) {
	fields := &validate.Fields{}
	update := channelUpdate{archived: body.Archived, standard: body.Default, restricted: body.PostingRestricted, threads: body.RepliesRestricted}
	if body.Name != nil {
		name := checkChannelName(fields, "name", *body.Name)
		update.name = &name
	}
	if body.Topic != nil {
		topic := fields.Line("topic", *body.Topic, 0, MaxChannelTopicLength)
		update.topic = &topic
	}
	if body.Description != nil {
		description := fields.Text("description", *body.Description, 0, MaxChannelDescriptionLength)
		update.description = &description
	}
	// A private channel never becomes public, and the main channel only loses its rank to another one:
	// both fields know one value.
	if body.Private != nil {
		if update.private = *body.Private; !update.private {
			fields.Add("private", apierror.FieldInvalid)
		}
	}
	if body.Main != nil {
		if update.main = *body.Main; !update.main {
			fields.Add("main", apierror.FieldInvalid)
		}
	}
	makesDefault := body.Default != nil && *body.Default
	if update.main && body.Default != nil && !*body.Default {
		fields.Add("default", apierror.FieldInvalid)
	}
	if body.AddExistingMembers != nil {
		if !makesDefault {
			fields.Add("addExistingMembers", apierror.FieldNotAllowed)
		}
		update.addExistingMembers = *body.AddExistingMembers
	}
	return update, fields.Err()
}

// onlyArchives reports whether the update asks for nothing but what an archived channel already is.
func (u channelUpdate) onlyArchives() bool {
	return u.name == nil && u.topic == nil && u.description == nil && !u.private && !u.main && u.standard == nil &&
		!u.restricts()
}

// restricts reports whether the update says anything about who may post in the channel.
func (u channelUpdate) restricts() bool {
	return u.restricted != nil || u.threads != nil
}

func notAllowed(field string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: apierror.FieldNotAllowed}})
}

// changedChannelFields names what differs between two states of a channel, in the spelling of the API.
func changedChannelFields(before, after dbgen.Conversation) []string {
	var changed []string
	for _, field := range []struct {
		name    string
		differs bool
	}{
		{"name", *before.Name != *after.Name},
		{"topic", before.Topic != after.Topic},
		{"description", before.Description != after.Description},
		{"private", before.Kind != after.Kind},
		{"archived", (before.ArchivedAt == nil) != (after.ArchivedAt == nil)},
		{"default", before.IsDefault != after.IsDefault},
		{"main", before.IsMain != after.IsMain},
		{"postingRestricted", before.PostingRestricted != after.PostingRestricted},
		{"repliesRestricted", before.RepliesRestricted != after.RepliesRestricted},
	} {
		if field.differs {
			changed = append(changed, field.name)
		}
	}
	return changed
}

func updateParams(conversation dbgen.Conversation) dbgen.UpdateConversationParams {
	return dbgen.UpdateConversationParams{
		SpaceID:           conversation.SpaceID,
		ID:                conversation.ID,
		Name:              conversation.Name,
		Topic:             conversation.Topic,
		Description:       conversation.Description,
		Kind:              conversation.Kind,
		IsDefault:         conversation.IsDefault,
		IsMain:            conversation.IsMain,
		ArchivedAt:        conversation.ArchivedAt,
		PostingRestricted: conversation.PostingRestricted,
		RepliesRestricted: conversation.RepliesRestricted,
	}
}

// next returns the channel as the update wants it, or the refusal of what its state does not allow. The
// steps follow one another the way somebody would take them by hand: bring the channel back, give it its
// rank, and only then narrow it down.
func (s *Service) next(conversation dbgen.Conversation, update channelUpdate) (dbgen.Conversation, error) {
	next := conversation
	if update.archived != nil && !*update.archived {
		next.ArchivedAt = nil
	}
	if next.ArchivedAt != nil {
		if update.onlyArchives() {
			return next, nil
		}
		return next, apierror.ConversationArchived()
	}
	if update.standard != nil {
		switch {
		case *update.standard && next.Kind != kindPublic:
			return next, notAllowed("default")
		case !*update.standard && conversation.IsMain:
			return next, apierror.MainChannel()
		}
		next.IsDefault = *update.standard
	}
	if update.main {
		if next.Kind != kindPublic {
			return next, notAllowed("main")
		}
		next.IsDefault, next.IsMain = true, true
	}
	if update.private && next.Kind == kindPublic {
		if next.IsDefault {
			return next, apierror.DefaultChannel()
		}
		next.Kind = kindPrivate
	}
	if update.archived != nil && *update.archived {
		if next.IsDefault {
			return next, apierror.DefaultChannel()
		}
		now := s.now()
		next.ArchivedAt = &now
	}
	if update.name != nil {
		next.Name = update.name
	}
	if update.topic != nil {
		next.Topic = *update.topic
	}
	if update.description != nil {
		next.Description = *update.description
	}
	if update.restricted != nil {
		next.PostingRestricted = *update.restricted
	}
	if update.threads != nil {
		next.RepliesRestricted = *update.threads
	}
	return next, nil
}

// UpdateConversation changes a channel, based on the state the caller has read. Whoever sends a field
// needs the right to change it, whether or not the value differs from what is stored.
func (s *Service) UpdateConversation(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, ifMatch *string, body openapi.ConversationUpdate) (openapi.Conversation, error) {
	update, err := readChannelUpdate(body)
	if err != nil {
		return openapi.Conversation{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.Conversation{}, err
	}

	var result openapi.Conversation
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if update.main {
			// A new main channel changes two channels. Both are locked in the order of their IDs, as
			// everywhere a transaction locks more than one conversation.
			params := dbgen.LockMainAndChannelParams{SpaceID: spaceID, ID: conversationID}
			if _, err := scope.Queries.LockMainAndChannel(ctx, params); err != nil {
				return fmt.Errorf("lock main channel and its successor: %w", err)
			}
		}
		conversation, own, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !isChannel(conversation) {
			return apierror.Forbidden()
		}
		manages := scope.Member.Can(authz.ManageChannels)
		switch {
		case (update.topic != nil || update.description != nil) && !scope.Member.CanDescribeChannel(own != nil):
			return apierror.Forbidden()
		case (update.name != nil || update.private) && !scope.Member.CanRenameChannel(conversation.CreatedBy):
			return apierror.Forbidden()
		// A private channel is seen by its members alone. Made private by somebody who is not in it, it could
		// be out of everybody's sight, with nobody to let anybody in.
		case update.private && conversation.Kind == kindPublic && own == nil:
			return apierror.Forbidden()
		case update.restricts() && !scope.Member.CanRestrictChannel(conversation.CreatedBy, own != nil):
			return apierror.Forbidden()
		case (update.archived != nil || update.standard != nil || update.main) && !manages:
			return apierror.Forbidden()
		}
		if conversation.Version != version {
			return apierror.PreconditionFailed()
		}
		next, err := s.next(conversation, update)
		if err != nil {
			return err
		}
		changed := changedChannelFields(conversation, next)
		// A shared channel stays in use, and the copy stays as it was created, while the connection lasts
		// (docs/specification.md 3.27): no archive, no default or main channel, and what is private stays private. Nor
		// can only certain people post in it: the other space decides about its own people.
		if (next.ArchivedAt != nil && conversation.ArchivedAt == nil) || (next.IsDefault && !conversation.IsDefault) ||
			(next.IsMain && !conversation.IsMain) || (next.PostingRestricted && !conversation.PostingRestricted) {
			link, err := activeLink(ctx, scope.Queries, spaceID, conversationID)
			if err != nil {
				return err
			}
			if link != nil {
				return apierror.ChannelShared()
			}
		}
		if next.IsMain && !conversation.IsMain {
			// Guests never belong to the main channel; they leave the channel before it becomes one.
			guests, err := guestCounts(ctx, scope.Queries, spaceID, []uuid.UUID{conversationID})
			if err != nil {
				return err
			}
			if guests[conversationID] > 0 {
				return apierror.ChannelHasGuests()
			}
		}
		// Everybody but the guests belongs to the main channel; a default channel takes them in when asked to.
		addEveryone := (next.IsMain && !conversation.IsMain) || (next.IsDefault && update.addExistingMembers)
		if len(changed) == 0 && !addEveryone {
			result, err = view(ctx, scope, conversation, own)
			return err
		}

		updated := conversation
		if len(changed) > 0 {
			if next.IsMain && !conversation.IsMain {
				if err := demoteMain(ctx, scope); err != nil {
					return err
				}
			}
			updated, err = scope.Queries.UpdateConversation(ctx, updateParams(next))
			if nameTaken(err) {
				return apierror.ChannelNameTaken()
			}
			if err != nil {
				return fmt.Errorf("update channel: %w", err)
			}
			if err := recordChannel(ctx, scope, audit.ChannelUpdated, conversationID, map[string]any{"changed": changed}); err != nil {
				return err
			}
		}
		var added int64
		if addEveryone {
			// Whoever comes back this way follows nothing in the channel either (forgetChannel).
			if err := forgetLeftBehind(ctx, scope.Queries, spaceID, conversationID); err != nil {
				return err
			}
			added, err = scope.Queries.AddActiveMembersToConversation(ctx, dbgen.AddActiveMembersToConversationParams{
				SpaceID: spaceID, ConversationID: conversationID, LastReadSeq: updated.LastSeq,
			})
			if err != nil {
				return fmt.Errorf("add members of the space to channel: %w", err)
			}
			if added > 0 {
				if err := countMembers(ctx, scope.Queries, &updated, int32(added)); err != nil {
					return err
				}
				// Nobody asked to be put there: who did it is on record, as for a single member. The bots of the
				// channel are not told of each, as everybody joins at once (docs/specification.md 3.26); the
				// workflows that welcome whoever joins hear of them all at once (3.25).
				err := recordChannel(ctx, scope, audit.ChannelMemberAdded, conversationID, map[string]any{"all": true, "count": added})
				if err != nil {
					return err
				}
				scope.Outbox.Occur(tenant.Occurrence{
					Kind: tenant.EveryoneJoined, SpaceID: spaceID, ConversationID: conversationID, Actor: scope.Member.ID,
				})
				if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, spaceID, conversationID); err != nil {
					return err
				}
			}
			if own, err = membershipOf(ctx, scope.Queries, spaceID, conversationID, scope.Member.ID); err != nil {
				return err
			}
		}
		if err := conversationChanged(ctx, scope.Queries, scope.Outbox, updated, conversation.Kind == kindPublic); err != nil {
			return err
		}
		if added > 0 {
			everyonesConversationsChanged(scope.Outbox, spaceID)
			if err := guestsSeeOthers(ctx, scope.Queries, scope.Outbox, updated); err != nil {
				return err
			}
		}
		result, err = view(ctx, scope, updated, own)
		return err
	})
	return result, err
}

// demoteMain takes the rank from the main channel of the space, which stays a default channel. The caller
// holds the lock of the space and gives the rank to another channel next.
func demoteMain(ctx context.Context, scope *tenant.Scope) error {
	former, err := scope.Queries.GetMainConversation(ctx, scope.Space.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load main channel: %w", err)
	}
	former.IsMain = false
	if former, err = scope.Queries.UpdateConversation(ctx, updateParams(former)); err != nil {
		return fmt.Errorf("demote main channel: %w", err)
	}
	if err := recordChannel(ctx, scope, audit.ChannelUpdated, former.ID, map[string]any{"changed": []string{"main"}}); err != nil {
		return err
	}
	return conversationChanged(ctx, scope.Queries, scope.Outbox, former, false)
}

// discard takes a channel out of use for good: it is gone for everybody at once, and a job removes it
// together with what was said in it. What was to be sent there later, what members saved from it and what they had
// begun to write there goes at once; they hear of it. The caller has locked it with lockDiscarding.
func (s *Service) discard(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, conversationID uuid.UUID) error {
	// A channel shared with another space ends its connection as it goes; the other space keeps its copy (3.27).
	if err := s.endSharingOf(ctx, tx, queries, outbox, spaceID, conversationID); err != nil {
		return err
	}
	if err := queries.MarkConversationDeleted(ctx, dbgen.MarkConversationDeletedParams{SpaceID: spaceID, ID: conversationID}); err != nil {
		return fmt.Errorf("delete channel: %w", err)
	}
	// A call in it ends with it, before the purge takes the call along.
	if err := s.closeCalls(ctx, tx, queries, spaceID, conversationID); err != nil {
		return err
	}
	if err := dropScheduledOfConversation(ctx, queries, outbox, spaceID, conversationID); err != nil {
		return err
	}
	saved, err := queries.DeleteSavedMessagesOfConversation(ctx, dbgen.DeleteSavedMessagesOfConversationParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("delete saved messages of channel: %w", err)
	}
	if err := s.savedGone(ctx, tx, outbox, spaceID, saved); err != nil {
		return err
	}
	if err := dropDraftsOfConversation(ctx, queries, outbox, spaceID, conversationID); err != nil {
		return err
	}
	if _, err := s.jobs.InsertTx(ctx, tx, PurgeArgs{SpaceID: spaceID, ConversationID: conversationID}, nil); err != nil {
		return fmt.Errorf("queue removal of channel: %w", err)
	}
	// What was forwarded from it goes with it, wherever it stands (3.32).
	return s.clearLater(ctx, tx, ForwardsClearArgs{SpaceID: spaceID, ConversationID: &conversationID})
}

// DeleteConversation deletes a channel.
func (s *Service) DeleteConversation(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := lockDiscarding(ctx, scope.Queries, spaceID, []uuid.UUID{conversationID}, false); err != nil {
			return err
		}
		conversation, _, err := lock(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if !isChannel(conversation) || !scope.Member.Can(authz.ManageChannels) {
			return apierror.Forbidden()
		}
		if conversation.IsDefault {
			return apierror.DefaultChannel()
		}
		if err := s.discard(ctx, scope.Tx, scope.Queries, scope.Outbox, spaceID, conversationID); err != nil {
			return err
		}
		if err := recordChannel(ctx, scope, audit.ChannelDeleted, conversationID, nil); err != nil {
			return err
		}
		if err := conversationChanged(ctx, scope.Queries, scope.Outbox, conversation, false); err != nil {
			return err
		}
		// Who shared only this channel with a guest is out of their sight now.
		return guestsSeeOthers(ctx, scope.Queries, scope.Outbox, conversation)
	})
}
