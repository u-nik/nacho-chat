package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// present turns stored messages into what the API hands out, as the acting member sees them: with the names
// of everybody a message shows (author, mentioned, those who answered) and its reactions. A guest sees the
// authors of what they read, but of the mentioned only whom they see otherwise as well: for them, the
// mention of anybody else stays text.
func (s *Service) present(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) ([]openapi.Message, error) {
	views := make([]openapi.Message, 0, len(messages))
	if len(messages) == 0 {
		return views, nil
	}
	named := make([]mentioned, len(messages))
	var memberIDs, messageIDs []uuid.UUID
	need := func(id uuid.UUID) {
		if !slices.Contains(memberIDs, id) {
			memberIDs = append(memberIDs, id)
		}
	}
	for i, message := range messages {
		messageIDs = append(messageIDs, message.ID)
		need(message.AuthorID)
		named[i] = mentionsIn(message.Body)
		for _, id := range named[i].members {
			need(id)
		}
		for _, id := range message.ReplyAuthors {
			need(id)
		}
	}
	rows, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: memberIDs})
	if err != nil {
		return nil, fmt.Errorf("load members of messages: %w", err)
	}
	seen, err := seenMembers(ctx, scope, memberIDs)
	if err != nil {
		return nil, err
	}
	members := make(map[uuid.UUID]openapi.MemberRef, len(rows))
	for _, row := range rows {
		avatar := row.AvatarID
		if !seen[row.ID] {
			// A guest reads who wrote in their conversation, also somebody who has left it since, but gets no
			// picture of a member they do not see: its route would answer them 404.
			avatar = nil
		}
		members[row.ID] = memberRef(scope.Space.ID, row.ID, row.Name, row.Status, row.Role, avatar)
	}
	attachments, err := attachmentsOf(ctx, scope, messageIDs)
	if err != nil {
		return nil, err
	}
	summaries, err := scope.Queries.SummarizeReactions(ctx, dbgen.SummarizeReactionsParams{
		SpaceID: scope.Space.ID, MessageIds: messageIDs, MemberID: scope.Member.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("load reactions: %w", err)
	}
	reactions := map[uuid.UUID][]openapi.Reaction{}
	for _, row := range summaries {
		reacted := row.Reacted
		reactions[row.MessageID] = append(reactions[row.MessageID], openapi.Reaction{Emoji: row.Emoji, Count: row.Count, Reacted: &reacted})
	}

	for i, message := range messages {
		view := openapi.Message{
			Id:             message.ID,
			ConversationId: message.ConversationID,
			Seq:            message.Seq,
			ClientId:       message.ClientID,
			Author:         members[message.AuthorID],
			Kind:           openapi.MessageKind(message.Kind),
			Body:           message.Body,
			Mentions:       []openapi.MemberRef{},
			MentionsAll:    named[i].everyone,
			Reactions:      []openapi.Reaction{},
			Attachments:    []openapi.File{},
			ThreadRootId:   message.ThreadRootID,
			Revision:       int(message.Revision),
			EditedAt:       message.EditedAt,
			DeletedAt:      message.DeletedAt,
			CreatedAt:      message.CreatedAt,
			Permalink:      s.public.Message(scope.Space.Slug, message.ConversationID.String(), message.ID.String()),
		}
		for _, id := range named[i].members {
			// An id nobody in the space answers to stays text, and so does one the reader does not see.
			if member, ok := members[id]; ok && seen[id] {
				view.Mentions = append(view.Mentions, member)
			}
		}
		if own := reactions[message.ID]; own != nil {
			view.Reactions = own
		}
		if files := attachments[message.ID]; files != nil {
			view.Attachments = files
		}
		if message.ReplyCount > 0 && message.LastReplyAt != nil {
			summary := openapi.ThreadSummary{
				ReplyCount:   int(message.ReplyCount),
				LastReplySeq: message.LastReplySeq,
				LastReplyAt:  *message.LastReplyAt,
				Participants: []openapi.MemberRef{},
			}
			for _, id := range message.ReplyAuthors {
				summary.Participants = append(summary.Participants, members[id])
			}
			view.Thread = &summary
		}
		views = append(views, view)
	}
	return views, nil
}

// show turns one stored message into what the API hands out.
func (s *Service) show(ctx context.Context, scope *tenant.Scope, message dbgen.Message) (openapi.Message, error) {
	views, err := s.present(ctx, scope, []dbgen.Message{message})
	if err != nil {
		return openapi.Message{}, err
	}
	return views[0], nil
}

// readable is find for what is said in a conversation: that is for its members only. A public channel
// shows itself to everybody in the space, its messages after joining.
func readable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, error) {
	conversation, own, err := find(ctx, scope, conversationID)
	if err != nil {
		return conversation, err
	}
	if own == nil {
		return conversation, apierror.Forbidden()
	}
	return conversation, nil
}

// writable is readable for a change: the conversation stays as it is until the transaction ends, so that
// nothing is written into a channel while it is being archived.
func writable(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) (dbgen.Conversation, error) {
	conversation, own, err := lock(ctx, scope, conversationID)
	if err != nil {
		return conversation, err
	}
	if own == nil {
		return conversation, apierror.Forbidden()
	}
	return conversation, nil
}

func invalidField(field, code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: code}})
}

// stream is where messages stand in a row: a conversation, or the answers to one of its messages.
type stream struct {
	conversationID uuid.UUID
	rootID         *uuid.UUID
}

// pageBounds checks from where a page of messages is read.
func pageBounds(before, after *int64) error {
	switch {
	case before != nil && after != nil:
		return invalidField("after", apierror.FieldNotAllowed)
	case before != nil && *before < 1:
		return invalidField("before", apierror.FieldInvalid)
	case after != nil && *after < 0:
		return invalidField("after", apierror.FieldInvalid)
	}
	return nil
}

// readPage returns a page of a stream in the order it was said: the latest messages, those before a
// sequence number or those after one. Deleted messages stand in it without text.
func (s *Service) readPage(ctx context.Context, scope *tenant.Scope, from stream, before, after *int64, size int) ([]openapi.Message, error) {
	spaceID := scope.Space.ID
	var messages []dbgen.Message
	var err error
	upTo := int64(math.MaxInt64)
	if before != nil {
		upTo = *before
	}
	switch {
	case from.rootID != nil && after != nil:
		messages, err = scope.Queries.ListRepliesAfter(ctx, dbgen.ListRepliesAfterParams{
			SpaceID: spaceID, ThreadRootID: *from.rootID, After: *after, MaxRows: int32(size),
		})
	case from.rootID != nil:
		messages, err = scope.Queries.ListRepliesBefore(ctx, dbgen.ListRepliesBeforeParams{
			SpaceID: spaceID, ThreadRootID: *from.rootID, Before: upTo, MaxRows: int32(size),
		})
		slices.Reverse(messages)
	case after != nil:
		messages, err = scope.Queries.ListMessagesAfter(ctx, dbgen.ListMessagesAfterParams{
			SpaceID: spaceID, ConversationID: from.conversationID, After: *after, MaxRows: int32(size),
		})
	default:
		messages, err = scope.Queries.ListMessagesBefore(ctx, dbgen.ListMessagesBeforeParams{
			SpaceID: spaceID, ConversationID: from.conversationID, Before: upTo, MaxRows: int32(size),
		})
		slices.Reverse(messages)
	}
	if err != nil {
		return nil, fmt.Errorf("list messages: %w", err)
	}
	return s.present(ctx, scope, messages)
}

// ListMessages returns a page of what was said in a conversation, in the order it was said: the latest
// messages, those before a sequence number or those after one. Deleted messages stand in it without text;
// answers in threads are not part of it.
func (s *Service) ListMessages(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, before, after *int64, limit *int) (openapi.MessageList, error) {
	list := openapi.MessageList{Items: []openapi.Message{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	if err := pageBounds(before, after); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		list.Items, err = s.readPage(ctx, scope, stream{conversationID: conversationID}, before, after, size)
		return err
	})
	return list, err
}

// Post is a message on its way into a conversation. ClientID names it for the client that sends it.
// ThreadRootID makes it an answer to that message; Kind is text unless a command says otherwise.
// Attachments are files the sender has uploaded for the conversation; with them the text may be empty.
type Post struct {
	ClientID     uuid.UUID
	Body         string
	Kind         openapi.MessageKind
	ThreadRootID *uuid.UUID
	Attachments  []uuid.UUID
}

// attachmentsIn returns the files a request names, none if it names none.
func attachmentsIn(body openapi.MessageCreate) []uuid.UUID {
	if body.Attachments == nil {
		return nil
	}
	return *body.Attachments
}

// minBodyLength is how much text a message needs: none if it carries files.
func minBodyLength(attachments int) int {
	if attachments > 0 {
		return 0
	}
	return 1
}

// CreateMessage says something in a conversation. clientId names the message for the client that sends
// it: the same one arriving again returns the message there is, and created is false.
func (s *Service) CreateMessage(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, body openapi.MessageCreate) (openapi.Message, bool, error) {
	return s.Send(ctx, accountID, spaceID, conversationID, Post{ClientID: body.ClientId, Body: body.Body, Attachments: attachmentsIn(body)})
}

// mayMention checks what a text asks of others: at most MaxMentionsPerMessage members by name, and
// everybody at once only for those the space lets. In a direct message everybody is a handful of people,
// and anybody may address them. It returns whom the text mentions: a guest names only whom they see, and
// the id of anybody else stays text that notifies nobody.
func mayMention(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, named mentioned) (mentioned, error) {
	if len(named.members) > MaxMentionsPerMessage {
		return named, invalidField("body", apierror.FieldInvalid)
	}
	if named.everyone && isChannel(conversation) && !scope.Member.Can(authz.MentionChannel, scope.Settings()) {
		return named, apierror.Forbidden()
	}
	if scope.Member.SeesWholeSpace() {
		return named, nil
	}
	seen, err := seenMembers(ctx, scope, named.members)
	if err != nil {
		return named, err
	}
	kept := mentioned{everyone: named.everyone}
	for _, id := range named.members {
		if seen[id] {
			kept.members = append(kept.members, id)
		}
	}
	return kept, nil
}

// recordMentions stores whom a message mentions, in place of what was stored for it before.
func recordMentions(ctx context.Context, scope *tenant.Scope, message dbgen.Message, named mentioned, replace bool) error {
	if replace {
		err := scope.Queries.DeleteMentionsOfMessage(ctx, dbgen.DeleteMentionsOfMessageParams{SpaceID: message.SpaceID, MessageID: message.ID})
		if err != nil {
			return fmt.Errorf("clear mentions: %w", err)
		}
	}
	if len(named.members) > 0 {
		err := scope.Queries.AddMentions(ctx, dbgen.AddMentionsParams{
			SpaceID:        message.SpaceID,
			MessageID:      message.ID,
			ConversationID: message.ConversationID,
			ThreadRootID:   message.ThreadRootID,
			Seq:            message.Seq,
			AuthorID:       message.AuthorID,
			MemberIds:      named.members,
		})
		if err != nil {
			return fmt.Errorf("store mentions: %w", err)
		}
	}
	if named.everyone {
		err := scope.Queries.AddMentionOfEveryone(ctx, dbgen.AddMentionOfEveryoneParams{
			SpaceID:        message.SpaceID,
			MessageID:      message.ID,
			ConversationID: message.ConversationID,
			ThreadRootID:   message.ThreadRootID,
			Seq:            message.Seq,
			AuthorID:       message.AuthorID,
		})
		if err != nil {
			return fmt.Errorf("store mention of everybody: %w", err)
		}
	}
	return nil
}

// Send stores a message and tells the conversation. It reports whether the message is new: the same one
// arriving again, by the id its client gave it, returns the message there is.
func (s *Service) Send(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, post Post) (openapi.Message, bool, error) {
	fields := &validate.Fields{}
	text := fields.Text("body", post.Body, minBodyLength(len(post.Attachments)), MaxMessageLength)
	if post.ClientID == uuid.Nil {
		fields.Add("clientId", apierror.FieldRequired)
	}
	if err := fields.Err(); err != nil {
		return openapi.Message{}, false, err
	}
	if err := checkAttachments(post.Attachments); err != nil {
		return openapi.Message{}, false, err
	}
	kind := post.Kind
	if kind == "" {
		kind = openapi.Text
	}
	named := mentionsIn(text)
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.Message{}, false, err
	}

	var result openapi.Message
	var created bool
	err = s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The lock on the conversation puts its messages in a row: each gets the next sequence number, and
		// the same message sent twice at once is stored once.
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		sent, err := scope.Queries.GetMessageByClientID(ctx, dbgen.GetMessageByClientIDParams{
			SpaceID: spaceID, ConversationID: conversationID, AuthorID: scope.Member.ID, ClientID: post.ClientID,
		})
		if err == nil {
			result, err = s.show(ctx, scope, sent)
			return err
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("look up message of client: %w", err)
		}
		if named, err = mayMention(ctx, scope, conversation, named); err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		var root *dbgen.Message
		var seq int64
		if post.ThreadRootID != nil {
			if root, err = s.noteReply(ctx, scope, conversationID, *post.ThreadRootID); err != nil {
				return err
			}
			seq = root.LastReplySeq
		} else if seq, err = scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversationID}); err != nil {
			return fmt.Errorf("assign sequence number: %w", err)
		}
		message, err := scope.Queries.CreateMessage(ctx, dbgen.CreateMessageParams{
			SpaceID:        spaceID,
			ID:             id,
			ConversationID: conversationID,
			Seq:            seq,
			AuthorID:       scope.Member.ID,
			ClientID:       post.ClientID,
			Body:           text,
			Kind:           string(kind),
			ThreadRootID:   post.ThreadRootID,
		})
		if err != nil {
			return fmt.Errorf("store message: %w", err)
		}
		if err := recordMentions(ctx, scope, message, named, false); err != nil {
			return err
		}
		if err := attach(ctx, scope, message, post.Attachments); err != nil {
			return err
		}
		// After its files: their names are searched with the text.
		if err := index(ctx, scope, message.ID); err != nil {
			return err
		}
		// Whom the message concerns is worked out after the commit, by worker (docs/specification.md 3.14).
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, NotifyArgs{SpaceID: spaceID, MessageID: message.ID}, nil); err != nil {
			return fmt.Errorf("queue notifications: %w", err)
		}
		if root == nil {
			// Whoever says something has read what came before.
			err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
				SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: seq,
			})
			if err != nil {
				return fmt.Errorf("set read state: %w", err)
			}
		} else if err := s.followReply(ctx, scope, *root, message, named); err != nil {
			return err
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		created = true
		if err := emitMessage(ctx, scope, openapi.MessageCreated, result, nil); err != nil {
			return err
		}
		if root != nil {
			return s.threadMoved(ctx, scope, *root)
		}
		return nil
	})
	return result, created, err
}

// emitMessage tells the conversation about a message. The event goes to everybody there: what the message
// is to the acting member alone (their own reactions) stays out of it. reaction is the one that caused the
// event, if one did.
func emitMessage(ctx context.Context, scope *tenant.Scope, kind openapi.MessageEventType, message openapi.Message, reaction *openapi.ReactionChange) error {
	reactions := make([]openapi.Reaction, 0, len(message.Reactions))
	for _, entry := range message.Reactions {
		reactions = append(reactions, openapi.Reaction{Emoji: entry.Emoji, Count: entry.Count})
	}
	message.Reactions = reactions
	mentions, err := mentionsForEveryoneIn(ctx, scope, message)
	if err != nil {
		return err
	}
	message.Mentions = mentions
	scope.Emit(events.ToConversation(scope.Space.ID, message.ConversationId), openapi.MessageEvent{
		Type: kind, SpaceId: scope.Space.ID, ConversationId: message.ConversationId, Message: message, Reaction: reaction,
	})
	return nil
}

// mentionsForEveryoneIn narrows the mentions of a message that goes to everybody in its conversation to
// whom all of them see: with guests in it, to the members of the conversation. Whoever reads the message
// anew gets the names they may see (present).
func mentionsForEveryoneIn(ctx context.Context, scope *tenant.Scope, message openapi.Message) ([]openapi.MemberRef, error) {
	if len(message.Mentions) == 0 {
		return message.Mentions, nil
	}
	guests, err := guestCounts(ctx, scope.Queries, scope.Space.ID, []uuid.UUID{message.ConversationId})
	if err != nil {
		return nil, err
	}
	if guests[message.ConversationId] == 0 {
		return message.Mentions, nil
	}
	ids := make([]uuid.UUID, 0, len(message.Mentions))
	for _, ref := range message.Mentions {
		ids = append(ids, ref.Id)
	}
	inside, err := scope.Queries.ListMembersAmong(ctx, dbgen.ListMembersAmongParams{
		SpaceID: scope.Space.ID, ConversationID: message.ConversationId, Ids: ids,
	})
	if err != nil {
		return nil, fmt.Errorf("check members of conversation: %w", err)
	}
	kept := make([]openapi.MemberRef, 0, len(message.Mentions))
	for _, ref := range message.Mentions {
		if slices.Contains(inside, ref.Id) {
			kept = append(kept, ref)
		}
	}
	return kept, nil
}

// GetMessage returns one message. A deleted one is gone: only the history still shows where it stood.
func (s *Service) GetMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && message.DeletedAt != nil) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		result, err = s.show(ctx, scope, message)
		return err
	})
	return result, err
}

// lockMessage returns a message for a change. The caller holds the lock of its conversation.
func lockMessage(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID) (dbgen.Message, error) {
	message, err := scope.Queries.LockMessage(ctx, dbgen.LockMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: messageID})
	if errors.Is(err, pgx.ErrNoRows) {
		return message, apierror.NotFound()
	}
	if err != nil {
		return message, fmt.Errorf("lock message: %w", err)
	}
	return message, nil
}

// UpdateMessage changes the text of a message of one's own.
func (s *Service) UpdateMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID, body openapi.MessageUpdate) (openapi.Message, error) {
	// Whether the text may be empty depends on the message: one with files needs none.
	fields := &validate.Fields{}
	text := fields.Text("body", body.Body, 0, MaxMessageLength)
	if err := fields.Err(); err != nil {
		return openapi.Message{}, err
	}
	named := mentionsIn(text)
	var result openapi.Message
	err := s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if message.DeletedAt != nil {
			return apierror.NotFound()
		}
		if !scope.Member.CanEditMessage(message.AuthorID) {
			return apierror.Forbidden()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if text == "" {
			files, err := scope.Queries.CountAttachments(ctx, dbgen.CountAttachmentsParams{SpaceID: spaceID, MessageID: &messageID})
			if err != nil {
				return fmt.Errorf("count attachments: %w", err)
			}
			if files == 0 {
				return invalidField("body", apierror.FieldRequired)
			}
		}
		// Saving the text as it stands is no edit: the message keeps looking untouched and nobody hears of it.
		changed := message.Body != text
		before := mentionsIn(message.Body)
		if changed {
			if named, err = mayMention(ctx, scope, conversation, named); err != nil {
				return err
			}
			message, err = scope.Queries.UpdateMessageBody(ctx, dbgen.UpdateMessageBodyParams{SpaceID: spaceID, ID: messageID, Body: text})
			if err != nil {
				return fmt.Errorf("update message: %w", err)
			}
			if err := recordMentions(ctx, scope, message, named, true); err != nil {
				return err
			}
			if err := index(ctx, scope, message.ID); err != nil {
				return err
			}
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		if changed {
			if err := emitMessage(ctx, scope, openapi.MessageUpdated, result, nil); err != nil {
				return err
			}
			if message.ThreadRootID != nil {
				// Whoever an answer mentions from now on follows its thread.
				return s.followMentioned(ctx, scope, message, named, before)
			}
		}
		return nil
	})
	return result, err
}

// DeleteMessage deletes a message: one's own, or anybody's for those who manage the space. The text is
// gone at once; the row stays without it, so that the sequence of the conversation keeps no gap.
func (s *Service) DeleteMessage(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) error {
	return s.tenants.InSpace(ctx, accountID, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		if !scope.Member.CanDeleteMessage(message.AuthorID) {
			return apierror.Forbidden()
		}
		if message.DeletedAt != nil {
			return nil
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		deleted, err := scope.Queries.MarkMessageDeleted(ctx, dbgen.MarkMessageDeletedParams{SpaceID: spaceID, ID: messageID})
		if err != nil {
			return fmt.Errorf("delete message: %w", err)
		}
		// With the text goes what hung on it: nobody is mentioned by a message that says nothing.
		if err := recordMentions(ctx, scope, deleted, mentioned{}, true); err != nil {
			return err
		}
		if err := scope.Queries.DeleteReactionsOfMessage(ctx, dbgen.DeleteReactionsOfMessageParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
			return fmt.Errorf("clear reactions: %w", err)
		}
		if err := scope.Queries.RemoveFromSearch(ctx, dbgen.RemoveFromSearchParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
			return fmt.Errorf("remove from search index: %w", err)
		}
		if err := scope.Queries.DeleteNotificationsOfMessage(ctx, dbgen.DeleteNotificationsOfMessageParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
			return fmt.Errorf("remove notifications: %w", err)
		}
		// Its files are gone for everybody at once; their objects stay for a while (DeletedFileRetention).
		if err := scope.Queries.MarkFilesOfMessageDeleted(ctx, dbgen.MarkFilesOfMessageDeletedParams{SpaceID: spaceID, MessageID: &messageID}); err != nil {
			return fmt.Errorf("delete files of message: %w", err)
		}
		if message.AuthorID != scope.Member.ID {
			err := audit.Record(ctx, scope.Queries, spaceID, audit.Event{
				Action:     audit.MessageDeleted,
				Actor:      scope.Member.ID,
				TargetType: audit.TargetMessage,
				Target:     messageID,
				Data:       map[string]any{"conversation": conversationID.String(), "author": message.AuthorID.String()},
			})
			if err != nil {
				return err
			}
		}
		shown, err := s.show(ctx, scope, deleted)
		if err != nil {
			return err
		}
		if err := emitMessage(ctx, scope, openapi.MessageUpdated, shown, nil); err != nil {
			return err
		}
		return nil
	})
}
