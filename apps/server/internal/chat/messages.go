package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// present turns stored messages into what the API hands out, as the acting member sees them: with the names
// of everybody a message shows (author, mentioned, those who answered, who pinned it) and its reactions. A
// guest sees the authors of what they read, but of the mentioned only whom they see otherwise as well: for
// them, the mention of anybody else stays text, and so does the mention of a group, none of which they see.
func (s *Service) present(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) ([]openapi.Message, error) {
	return s.presentTo(ctx, scope, messages, !scope.Member.SeesWholeSpace())
}

// presentTo is present for a reader who sees only part of the space (narrowed, a guest), or for everybody: an
// event about a message goes to the whole conversation, whoever caused it (emitMessage).
func (s *Service) presentTo(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message, narrowed bool) ([]openapi.Message, error) {
	views := make([]openapi.Message, 0, len(messages))
	if len(messages) == 0 {
		return views, nil
	}
	forwards, err := forwardsIn(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	selfDeleting, err := selfDeletingAmong(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	named := make([]mentioned, len(messages))
	var memberIDs, messageIDs, groupIDs []uuid.UUID
	need := func(id uuid.UUID) {
		if !slices.Contains(memberIDs, id) {
			memberIDs = append(memberIDs, id)
		}
	}
	names := func(text mentioned) {
		for _, id := range text.members {
			need(id)
		}
		for _, id := range text.groups {
			if !slices.Contains(groupIDs, id) {
				groupIDs = append(groupIDs, id)
			}
		}
	}
	for i, message := range messages {
		messageIDs = append(messageIDs, message.ID)
		need(message.AuthorID)
		named[i] = mentionsIn(message.Body)
		names(named[i])
		for _, id := range message.ReplyAuthors {
			need(id)
		}
		if row, ok := forwards[message.ID]; ok {
			names(mentionsIn(row.MessageForward.Body))
			if row.MessageForward.AuthorID != nil {
				need(*row.MessageForward.AuthorID)
			}
		}
	}
	pinRows, err := scope.Queries.ListPinsOfMessages(ctx, dbgen.ListPinsOfMessagesParams{SpaceID: scope.Space.ID, MessageIds: messageIDs})
	if err != nil {
		return nil, fmt.Errorf("load pins: %w", err)
	}
	pins := make(map[uuid.UUID]dbgen.ListPinsOfMessagesRow, len(pinRows))
	for _, row := range pinRows {
		pins[row.MessageID] = row
		need(row.PinnedBy)
	}
	actions, err := actionsOf(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	for _, shown := range actions {
		for _, id := range membersOfActions(shown) {
			need(id)
		}
	}
	calls, err := callsOfMessages(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	for _, call := range calls {
		for _, id := range call.present {
			need(id)
		}
	}
	rows, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: memberIDs})
	if err != nil {
		return nil, fmt.Errorf("load members of messages: %w", err)
	}
	seen := make(map[uuid.UUID]bool, len(memberIDs))
	if narrowed {
		if seen, err = seenMembers(ctx, scope, memberIDs); err != nil {
			return nil, err
		}
	} else {
		for _, id := range memberIDs {
			seen[id] = true
		}
	}
	members := make(map[uuid.UUID]openapi.MemberRef, len(rows))
	statuses := make(map[uuid.UUID]customstatus.Row, len(rows))
	for _, row := range rows {
		avatar := row.AvatarID
		if !seen[row.ID] {
			// A guest reads who wrote in their conversation, also somebody who has left it since, but gets no
			// picture of a member they do not see: its route would answer them 404. Nor do they get the status of one.
			avatar = nil
		} else {
			statuses[row.ID] = customstatus.Row{
				Emoji: row.CustomStatusEmoji, Text: row.CustomStatusText, Until: row.CustomStatusUntil,
				EmojiID: row.StatusEmojiID, EmojiName: row.StatusEmojiName, EmojiImage: row.StatusEmojiImage, EmojiAnimated: row.StatusEmojiAnimated,
			}
		}
		members[row.ID] = memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.Role, avatar, row.ExternalSpace)
	}
	groups := map[uuid.UUID]openapi.GroupRef{}
	if len(groupIDs) > 0 && !narrowed {
		refs, err := scope.Queries.ListGroupRefs(ctx, dbgen.ListGroupRefsParams{SpaceID: scope.Space.ID, Ids: groupIDs})
		if err != nil {
			return nil, fmt.Errorf("load groups of messages: %w", err)
		}
		for _, ref := range refs {
			groups[ref.ID] = openapi.GroupRef{Id: ref.ID, Handle: ref.Handle}
		}
	}
	attachments, err := attachmentsOf(ctx, scope, messageIDs)
	if err != nil {
		return nil, err
	}
	previews, err := s.linkPreviewsOf(ctx, scope, messages, forwards)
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
	acknowledgements, err := acknowledgementsOf(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	emoji, err := customEmojiRefs(ctx, scope, messages, reactions)
	if err != nil {
		return nil, err
	}
	forwarded, err := forwardedEmoji(ctx, scope, forwards)
	if err != nil {
		return nil, err
	}

	replied, err := s.repliedTo(ctx, scope, messages, narrowed)
	if err != nil {
		return nil, err
	}

	for i, message := range messages {
		view := openapi.Message{
			Id:             message.ID,
			ConversationId: message.ConversationID,
			Seq:            message.Seq,
			ClientId:       message.ClientID,
			Author:         withStatus(members[message.AuthorID], scope.Space.ID, statuses[message.AuthorID]),
			Kind:           openapi.MessageKind(message.Kind),
			Body:           message.Body,
			Mentions:       []openapi.MemberRef{},
			MentionsAll:    named[i].everyone,
			GroupMentions:  []openapi.GroupRef{},
			Reactions:      []openapi.Reaction{},
			Attachments:    []openapi.File{},
			ThreadRootId:   message.ThreadRootID,
			Revision:       int(message.Revision),
			EditedAt:       message.EditedAt,
			DeletedAt:      message.DeletedAt,
			CreatedAt:      message.CreatedAt,
			Permalink:      s.public.Message(scope.Space.Slug, message.ConversationID.String(), message.ID.String()),
			Label:          labelView(message),
		}
		if message.ConversationSeq != nil && message.ThreadRootID != nil {
			view.ConversationPlace = &openapi.ConversationPlace{
				Seq: *message.ConversationSeq, ThreadSeq: message.Seq, Root: replied[*message.ThreadRootID],
			}
		}
		// A pod of the previous release deletes the message and leaves these.
		if message.DeletedAt == nil {
			view.Via = message.Via
			view.Priority = (*openapi.MessagePriority)(message.Priority)
			if given, ok := acknowledgements[message.ID]; ok {
				view.Acknowledgement = &given
			}
		}
		for _, id := range named[i].members {
			// An id nobody in the space answers to stays text, and so does one the reader does not see.
			if member, ok := members[id]; ok && seen[id] {
				view.Mentions = append(view.Mentions, member)
			}
		}
		for _, id := range named[i].groups {
			// So does the id of a group that does not exist (any more).
			if group, ok := groups[id]; ok {
				view.GroupMentions = append(view.GroupMentions, group)
			}
		}
		if own := reactions[message.ID]; own != nil {
			view.Reactions = own
		}
		used := []openapi.CustomEmojiRef{}
		if own := emoji[message.ID]; own != nil {
			used = own
		}
		view.CustomEmoji = &used
		if row, ok := forwards[message.ID]; ok {
			// The files belong to what the message forwards; it has none besides.
			view.Forwarded, err = s.forwardView(scope, row, members, seen, groups, attachments[message.ID], forwarded[message.ID])
			if err != nil {
				return nil, err
			}
		} else if files := attachments[message.ID]; files != nil {
			view.Attachments = files
		}
		// A deleted message has no pin; one a pod of the previous release left behind does not show.
		if pin, ok := pins[message.ID]; ok && message.DeletedAt == nil {
			view.Pinned = &openapi.MessagePin{By: members[pin.PinnedBy], At: pin.PinnedAt}
		}
		// Nor buttons: a pod of the previous release deletes the message and leaves them.
		if shown, ok := actions[message.ID]; ok && message.DeletedAt == nil {
			if view.Actions, err = actionsView(shown, members, s.now()); err != nil {
				return nil, err
			}
		}
		if ending, ok := selfDeleting[message.ID]; ok {
			view.SelfDeleting = &ending
		}
		// A deleted entry shows no call either.
		if call, ok := calls[message.ID]; ok && message.DeletedAt == nil {
			shown := callView(call, members)
			view.Call = &shown
		}
		shown := []openapi.LinkPreview{}
		if own := previews[message.ID]; own != nil {
			shown = own
		}
		view.Previews = &shown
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

// repliedTo returns the messages whose threads the given replies come from, as far as those also went to the
// conversation: next to them, the history names what they answer (docs/specification.md 3.8).
func (s *Service) repliedTo(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message, narrowed bool) (map[uuid.UUID]openapi.RepliedMessage, error) {
	var ids []uuid.UUID
	for _, message := range messages {
		if message.ConversationSeq != nil && message.ThreadRootID != nil && !slices.Contains(ids, *message.ThreadRootID) {
			ids = append(ids, *message.ThreadRootID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	roots, err := scope.Queries.ListMessagesByIDs(ctx, dbgen.ListMessagesByIDsParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("load roots of replies: %w", err)
	}
	// A root is no reply: this goes no deeper.
	views, err := s.presentTo(ctx, scope, roots, narrowed)
	if err != nil {
		return nil, err
	}
	replied := make(map[uuid.UUID]openapi.RepliedMessage, len(views))
	for i, view := range views {
		view = said(view)
		// Its reactions show their emoji elsewhere.
		emoji := []openapi.CustomEmojiRef{}
		for _, ref := range *view.CustomEmoji {
			if strings.Contains(view.Body, ref.Id.String()) {
				emoji = append(emoji, ref)
			}
		}
		var callStartedWith *openapi.CallStart
		if view.Call != nil {
			callStartedWith = view.Call.StartedWith
		}
		replied[view.Id] = openapi.RepliedMessage{
			Id: view.Id, Kind: view.Kind, Body: view.Body, Mentions: view.Mentions, GroupMentions: view.GroupMentions,
			CustomEmoji: emoji, AttachmentCount: len(view.Attachments), CallStartedWith: callStartedWith, DeletedAt: view.DeletedAt,
			Revision: view.Revision, LastReplySeq: roots[i].LastReplySeq,
		}
	}
	return replied, nil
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
// sequence number or those after one. Deleted messages stand in it without text. In a conversation, a reply that was
// also sent there has its place there as its sequence number: a client puts the page in a row and asks for the next
// one by it.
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
		var rows []dbgen.ListMessagesAfterRow
		rows, err = scope.Queries.ListMessagesAfter(ctx, dbgen.ListMessagesAfterParams{
			SpaceID: spaceID, ConversationID: from.conversationID, After: *after, MaxRows: int32(size),
		})
		for _, row := range rows {
			messages = append(messages, row.Message)
		}
	default:
		var rows []dbgen.ListMessagesBeforeRow
		rows, err = scope.Queries.ListMessagesBefore(ctx, dbgen.ListMessagesBeforeParams{
			SpaceID: spaceID, ConversationID: from.conversationID, Before: upTo, MaxRows: int32(size),
		})
		for _, row := range slices.Backward(rows) {
			messages = append(messages, row.Message)
		}
	}
	if err != nil {
		return nil, fmt.Errorf("list messages: %w", err)
	}
	views, err := s.present(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	if from.rootID == nil {
		placeInHistory(views)
	}
	return views, nil
}

// placeInHistory gives replies that were also sent to their conversation the sequence number they have there, as its
// history shows them.
func placeInHistory(views []openapi.Message) {
	for i, view := range views {
		if view.ConversationPlace != nil {
			views[i].Seq = view.ConversationPlace.Seq
		}
	}
}

// ListMessages returns a page of what was said in a conversation, in the order it was said: the latest
// messages, those before a sequence number or those after one. Deleted messages stand in it without text;
// answers in threads are part of it only where they were also sent to the conversation.
func (s *Service) ListMessages(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, before, after *int64, limit *int) (openapi.MessageList, error) {
	list := openapi.MessageList{Items: []openapi.Message{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	if err := pageBounds(before, after); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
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
	// Forward is a message whose copy goes along, nil for none; the text is the comment then, and may be empty
	// (docs/specification.md 3.32).
	Forward *uuid.UUID
	// SelfDeleting is for how many seconds whoever opens the message reads it, nil for one that does not delete itself
	// (docs/specification.md 3.7). Only a person who is here sends one.
	SelfDeleting *openapi.ReadableSeconds
	// AlsoInConversation gives an answer a place in the history of the conversation as well (docs/specification.md
	// 3.8).
	AlsoInConversation bool
	// Priority says how the message stands out, nil for one like any other, and AcknowledgementRequested asks
	// everybody in the conversation to confirm it (docs/specification.md 3.7). A reply takes neither, nor does an
	// application send them.
	Priority                 *openapi.MessagePriority
	AcknowledgementRequested bool
	// Label is how a message of an incoming webhook or of a workflow labels itself, next to its bot, and how the
	// notice the application writes as a bot marks itself (3.26); nil for every other message. Whoever sends checked
	// it (docs/specification.md 3.23, 3.25).
	Label *Label
	// MentionChannel, when set, decides instead of the sender's role whether the message may address everybody at
	// once: an incoming webhook carries this permission itself.
	MentionChannel *bool
	// Admitted says that whoever may post in the channel let the message in when they set up what sends it: an incoming
	// webhook, or a workflow that is switched on in the channel or names it (CheckPosting). Its bot then posts there
	// without being named (docs/specification.md 3.5).
	Admitted bool
	// Actions are the buttons the message carries, nil for none. Only a bot sends them; in this release only the bot
	// of a workflow (docs/specification.md 3.7, 3.25).
	Actions *Actions
	// FromComposer says that the message is what the author had begun to write where it goes: their draft there goes
	// with it (docs/specification.md 3.7).
	FromComposer bool
	// scheduled is the scheduled message whose files go out with it; a message sent now takes none of those.
	scheduled *uuid.UUID
	// via is the application a scheduled message was written through; what is sent now has it from who sends it
	// (tenant.Scope).
	via *string
}

// Label is a name, an emoji, or both, that a message shows next to its author and never instead of it.
type Label struct {
	Name  *string
	Emoji *string
}

// labelView shows the label of a stored message; a deleted message and one without a label have none.
func labelView(message dbgen.Message) *openapi.MessageLabel {
	if message.DeletedAt != nil || (message.LabelName == nil && message.LabelEmoji == nil) {
		return nil
	}
	return &openapi.MessageLabel{Name: message.LabelName, Emoji: message.LabelEmoji}
}

// attachmentsIn returns the files a request names, none if it names none.
func attachmentsIn(named *[]uuid.UUID) []uuid.UUID {
	if named == nil {
		return nil
	}
	return *named
}

// fromComposer reads what a request says about the draft of its place.
func fromComposer(keepDraft *bool) bool {
	return keepDraft == nil || !*keepDraft
}

// forwardIn returns the message a request forwards, nil if it forwards none.
func forwardIn(named *openapi.ForwardCreate) *uuid.UUID {
	if named == nil {
		return nil
	}
	return &named.MessageId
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
func (s *Service) CreateMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.ConversationMessageCreate) (openapi.Message, bool, error) {
	return s.Send(ctx, who, spaceID, conversationID, Post{
		ClientID: body.ClientId, Body: body.Body, Attachments: attachmentsIn(body.Attachments), Forward: forwardIn(body.Forward),
		Priority: body.Priority, AcknowledgementRequested: body.AcknowledgementRequested != nil && *body.AcknowledgementRequested,
		SelfDeleting: readableFor(body.SelfDeleting),
		// What somebody writes to a forwarded message, they write next to the composer: its draft stays, whatever the
		// request says.
		FromComposer: body.Forward == nil && fromComposer(body.KeepDraft),
	})
}

// mayMention checks what a text asks of others: at most MaxMentionsPerMessage members by name and
// MaxGroupMentionsPerMessage groups, and everybody at once, or a group so large that it is a broadcast, only
// for those the space lets. In a direct message everybody is a handful of people, and anybody but a connected
// application may address them. It returns whom the text mentions: a guest names only whom they see and no group, and the id of
// anybody else stays text that notifies nobody.
func mayMention(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, named mentioned, broadcast *bool) (mentioned, error) {
	if len(named.members) > MaxMentionsPerMessage || len(named.groups) > MaxGroupMentionsPerMessage {
		return named, invalidField("body", apierror.FieldInvalid)
	}
	if !scope.Member.SeesWholeSpace() {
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
		named = kept
	}
	// An application calls nobody together, whatever the person may do, not even the few of a direct message
	// (docs/specification.md 3.30).
	if scope.Via != nil && named.everyone {
		return named, apierror.Forbidden()
	}
	allowed := scope.Via == nil && scope.Member.Can(authz.MentionAll)
	if broadcast != nil {
		allowed = *broadcast
	}
	if !isChannel(conversation) || allowed {
		return named, nil
	}
	if named.everyone {
		return named, apierror.Forbidden()
	}
	if len(named.groups) == 0 {
		return named, nil
	}
	groups, err := scope.Queries.ListMentionedGroups(ctx, dbgen.ListMentionedGroupsParams{SpaceID: scope.Space.ID, Ids: named.groups})
	if err != nil {
		return named, fmt.Errorf("load mentioned groups: %w", err)
	}
	for _, group := range groups {
		if group.MemberCount > GroupMentionFreeMembers {
			return named, apierror.Forbidden()
		}
	}
	return named, nil
}

// placeOf returns where a message counts as unread: at its place in the conversation, or in its thread, named by the
// root. An answer that was also sent to the conversation counts there, for its mentions and for whom they notify.
func placeOf(message dbgen.Message) (rootID *uuid.UUID, seq int64) {
	if message.ConversationSeq != nil {
		return nil, *message.ConversationSeq
	}
	return message.ThreadRootID, message.Seq
}

// recordMentions stores whom a message mentions. before is what its text mentioned until now, nil for a
// new message. A group the text mentions anew stands for its members who belong to the conversation now;
// one it mentioned before keeps the members it had then (docs/specification.md 3.21).
func recordMentions(ctx context.Context, scope *tenant.Scope, message dbgen.Message, named mentioned, before *mentioned) error {
	rootID, seq := placeOf(message)
	fresh := named.groups
	if before != nil {
		// Never nil: the query would read no array as unknown and keep every row of a group.
		kept := slices.DeleteFunc(append([]uuid.UUID{}, named.groups...), func(id uuid.UUID) bool { return !slices.Contains(before.groups, id) })
		fresh = slices.DeleteFunc(slices.Clone(named.groups), func(id uuid.UUID) bool { return slices.Contains(before.groups, id) })
		err := scope.Queries.DeleteMentionsOfMessageExceptGroups(ctx, dbgen.DeleteMentionsOfMessageExceptGroupsParams{
			SpaceID: message.SpaceID, MessageID: message.ID, KeptGroupIds: kept,
		})
		if err != nil {
			return fmt.Errorf("clear mentions: %w", err)
		}
	}
	if len(fresh) > 0 {
		err := scope.Queries.AddGroupMentions(ctx, dbgen.AddGroupMentionsParams{
			SpaceID:        message.SpaceID,
			MessageID:      message.ID,
			ConversationID: message.ConversationID,
			ThreadRootID:   rootID,
			Seq:            seq,
			AuthorID:       message.AuthorID,
			GroupIds:       fresh,
		})
		if err != nil {
			return fmt.Errorf("store mentions of groups: %w", err)
		}
	}
	if len(named.members) > 0 {
		err := scope.Queries.AddMentions(ctx, dbgen.AddMentionsParams{
			SpaceID:        message.SpaceID,
			MessageID:      message.ID,
			ConversationID: message.ConversationID,
			ThreadRootID:   rootID,
			Seq:            seq,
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
			ThreadRootID:   rootID,
			Seq:            seq,
			AuthorID:       message.AuthorID,
		})
		if err != nil {
			return fmt.Errorf("store mention of everybody: %w", err)
		}
	}
	return nil
}

// prepared is a post as far as it can be checked without the database: its text in the form it is stored in,
// whom it mentions, and the id the message gets.
type prepared struct {
	Post
	id    uuid.UUID
	text  string
	named mentioned
	// author writes the message: the acting member, or the bot a custom command answers as (SendForCommand).
	author uuid.UUID
	// unread leaves the message unread for the acting member, who did not write it: the later answer of a custom
	// command, which comes when they may have moved on (SendForCommand).
	unread bool
}

// isReply reports whether the post stays in a thread: one that also goes to the conversation is a message there.
func (p Post) isReply() bool {
	return p.ThreadRootID != nil && !p.AlsoInConversation
}

func (p Post) labelName() *string {
	if p.Label == nil {
		return nil
	}
	return p.Label.Name
}

func (p Post) labelEmoji() *string {
	if p.Label == nil {
		return nil
	}
	return p.Label.Emoji
}

// preparePost checks a post as far as that goes without the database.
func preparePost(post Post) (prepared, error) {
	fields := &validate.Fields{}
	least := minBodyLength(len(post.Attachments))
	if post.Forward != nil {
		least = 0
		if len(post.Attachments) > 0 {
			fields.Add("attachments", apierror.FieldNotAllowed)
		}
	}
	if post.SelfDeleting != nil {
		// Of text alone: the object of a deleted file stays for a while, and a copy would be another message's.
		least = 1
		if len(post.Attachments) > 0 {
			fields.Add("attachments", apierror.FieldNotAllowed)
		}
		if post.Forward != nil {
			fields.Add("forward", apierror.FieldNotAllowed)
		}
		if post.ThreadRootID != nil {
			fields.Add("selfDeleting", apierror.FieldNotAllowed)
		} else if !post.SelfDeleting.Valid() {
			fields.Add("selfDeleting", apierror.FieldInvalid)
		}
	}
	text := fields.Text("body", post.Body, least, MaxMessageLength)
	if post.ClientID == uuid.Nil {
		fields.Add("clientId", apierror.FieldRequired)
	}
	if post.AlsoInConversation && post.ThreadRootID == nil {
		fields.Add("alsoInConversation", apierror.FieldNotAllowed)
	}
	checkPriority(fields, post)
	post.Actions = prepareActions(fields, post.Actions)
	if err := fields.Err(); err != nil {
		return prepared{}, err
	}
	if err := checkAttachments(post.Attachments); err != nil {
		return prepared{}, err
	}
	if post.Kind == "" {
		post.Kind = openapi.Text
	}
	id, err := uuid.NewV7()
	if err != nil {
		return prepared{}, err
	}
	return prepared{Post: post, id: id, text: text, named: mentionsIn(text)}, nil
}

// Send stores a message and tells the conversation. It reports whether the message is new: the same one
// arriving again, by the id its client gave it, returns the message there is.
func (s *Service) Send(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, post Post) (openapi.Message, bool, error) {
	ready, err := preparePost(post)
	if err != nil {
		return openapi.Message{}, false, err
	}
	var result openapi.Message
	var created bool
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result, created, err = s.send(ctx, scope, conversationID, ready)
		return err
	})
	return result, created, err
}

// messageChange is what caused an event about a message besides the message itself, if anything: a reaction, an
// acknowledgement or a pin. occurred is what the bots that subscribed to the conversation hear of it
// (docs/specification.md 3.26), empty where they hear nothing: a preview, a thumbnail, an acknowledgement, a pin, the
// count of a thread's replies.
type messageChange struct {
	reaction        *openapi.ReactionChange
	acknowledgement *openapi.AcknowledgementChange
	pin             *openapi.PinChange
	occurred        tenant.OccurrenceKind
	// mentioned are the members a new message names, or an edit names anew.
	mentioned []uuid.UUID
	// actor, if set, is who caused what occurred: the stand-in whose message or reaction a copy from the other space
	// of a shared conversation brings (5.14), where no member of this space acts.
	actor uuid.UUID
}

// sendRefusal is a refusal of send together with what it means for a scheduled message that fails at its time.
type sendRefusal struct {
	failure openapi.ScheduledMessageFailure
	err     error
}

func (r *sendRefusal) Error() string { return r.err.Error() }
func (r *sendRefusal) Unwrap() error { return r.err }

// refusedAs names what a refusal of the API means for a scheduled message. Any other error stays as it is.
func refusedAs(failure openapi.ScheduledMessageFailure, err error) error {
	var refused *apierror.Error
	if !errors.As(err, &refused) {
		return err
	}
	return &sendRefusal{failure: failure, err: err}
}

// Refusal says why sending refused a message, in the words a scheduled message fails with at its time
// (docs/specification.md 3.19); a step of a workflow reads the same (3.25), also of reacting and of adding somebody
// to a channel. It reports false for an error that is no such refusal: one that came before the conversation was
// looked at, or one of the database.
func Refusal(err error) (openapi.ScheduledMessageFailure, bool) {
	var refusal *sendRefusal
	if !errors.As(err, &refusal) {
		return "", false
	}
	return refusal.failure, true
}

// ErrMessageGone means that the message to react to does not exist or is deleted, and ErrMemberGone that the member
// to add to a channel is no active member of the space: a step of a workflow fails with message_gone and
// recipient_gone (docs/specification.md 3.25). For a request each is not_found, as it was before.
var (
	ErrMessageGone = errors.New("chat: the message is gone")
	ErrMemberGone  = errors.New("chat: the member is no active member")
)

// messageGone is not_found for a message that is gone, which a workflow tells apart (ErrMessageGone).
func messageGone() error {
	return fmt.Errorf("%w: %w", ErrMessageGone, apierror.NotFound())
}

// memberGone is not_found for a member who is no active member, which a workflow tells apart (ErrMemberGone).
func memberGone() error {
	return fmt.Errorf("%w: %w", ErrMemberGone, apierror.NotFound())
}

// send is Send within a transaction of the member who sends: for a request, and for a scheduled message at its
// time, which is sent as if its author sent it then (ScheduledSendWorker).
func (s *Service) send(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, post prepared) (openapi.Message, bool, error) {
	spaceID := scope.Space.ID
	author := scope.Member.ID
	if post.author != uuid.Nil {
		author = post.author
	}
	if marksForbidden(scope, post.Post) || (post.SelfDeleting != nil && (scope.Member.Bot || scope.Via != nil)) {
		return openapi.Message{}, false, apierror.Forbidden()
	}
	var counted []uuid.UUID
	if post.Forward != nil {
		if scope.Member.Bot || scope.Via != nil {
			// Only a person who is here forwards (docs/specification.md 3.32).
			return openapi.Message{}, false, apierror.Forbidden()
		}
		var err error
		if counted, err = lineUpForForward(ctx, scope, *post.Forward); err != nil {
			return openapi.Message{}, false, err
		}
	}
	// The lock on the conversation puts its messages in a row: each gets the next sequence number, and the same
	// message sent twice at once is stored once.
	conversation, err := writable(ctx, scope, conversationID)
	if err != nil {
		return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureNoAccess, err)
	}
	sent, err := scope.Queries.GetMessageByClientID(ctx, dbgen.GetMessageByClientIDParams{
		SpaceID: spaceID, ConversationID: conversationID, AuthorID: author, ClientID: post.ClientID,
	})
	if err == nil {
		result, err := s.show(ctx, scope, sent)
		return result, false, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return openapi.Message{}, false, fmt.Errorf("look up message of client: %w", err)
	}
	named, err := mayMention(ctx, scope, conversation, post.named, post.MentionChannel)
	if err != nil {
		// Too many members by name is a matter of the text; forbidden is everybody at once.
		var refused *apierror.Error
		if errors.As(err, &refused) && refused.Code == apierror.CodeForbidden {
			return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureMentionNotAllowed, err)
		}
		return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureInvalid, err)
	}
	// Whom the text names for the one who sends it: everything below goes by that.
	post.named = named
	if conversation.ArchivedAt != nil {
		return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureArchived, apierror.ConversationArchived())
	}
	if !post.Admitted {
		if err := checkPosting(ctx, scope, conversation, post.isReply()); err != nil {
			return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailurePostingRestricted, err)
		}
	}
	// Its text is stored apart, and nothing below sees it.
	body := post.text
	if post.SelfDeleting != nil {
		if err := maySelfDelete(ctx, scope, conversation); err != nil {
			return openapi.Message{}, false, err
		}
		body = ""
	}
	var taken *forwarding
	if post.Forward != nil {
		if taken, err = s.takeForward(ctx, scope, *post.Forward, counted); err != nil {
			return openapi.Message{}, false, err
		}
		post.id = idAfter(post.id, taken.original)
	}
	var root *dbgen.Message
	var seq int64
	var conversationSeq *int64
	if post.ThreadRootID == nil || post.AlsoInConversation {
		if seq, err = scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversationID}); err != nil {
			return openapi.Message{}, false, fmt.Errorf("assign sequence number: %w", err)
		}
	}
	if post.ThreadRootID != nil {
		if post.AlsoInConversation {
			place := seq
			conversationSeq = &place
		}
		if root, err = s.noteReply(ctx, scope, conversationID, *post.ThreadRootID, author); err != nil {
			return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureThreadGone, err)
		}
		seq = root.LastReplySeq
	}
	via := scope.Via
	if post.via != nil {
		via = post.via
	}
	message, err := scope.Queries.CreateMessage(ctx, dbgen.CreateMessageParams{
		SpaceID:                  spaceID,
		ID:                       post.id,
		ConversationID:           conversationID,
		Seq:                      seq,
		AuthorID:                 author,
		ClientID:                 post.ClientID,
		Body:                     body,
		Kind:                     string(post.Kind),
		ThreadRootID:             post.ThreadRootID,
		LabelName:                post.labelName(),
		LabelEmoji:               post.labelEmoji(),
		Via:                      via,
		ConversationSeq:          conversationSeq,
		Priority:                 (*string)(post.Priority),
		AcknowledgementRequested: post.AcknowledgementRequested,
	})
	if err != nil {
		return openapi.Message{}, false, fmt.Errorf("store message: %w", err)
	}
	if post.SelfDeleting != nil {
		if err := s.storeSelfDeleting(ctx, scope, message, post.text, *post.SelfDeleting); err != nil {
			return openapi.Message{}, false, err
		}
	}
	if err := recordMentions(ctx, scope, message, post.named, nil); err != nil {
		return openapi.Message{}, false, err
	}
	if err := recordEmojiUses(ctx, scope, message); err != nil {
		return openapi.Message{}, false, err
	}
	if err := attach(ctx, scope, message, post.Attachments, post.scheduled); err != nil {
		return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureInvalid, err)
	}
	if post.Actions != nil {
		if err := s.attachActions(ctx, scope, message, post.Actions); err != nil {
			return openapi.Message{}, false, refusedAs(openapi.ScheduledMessageFailureInvalid, err)
		}
	}
	if taken != nil {
		if err := s.storeForward(ctx, scope, message, taken); err != nil {
			return openapi.Message{}, false, err
		}
	}
	if err := s.notePreviews(ctx, scope, message, taken.text(), true); err != nil {
		return openapi.Message{}, false, err
	}
	// After its files: their names are searched with the text.
	if err := s.index(ctx, scope, message); err != nil {
		return openapi.Message{}, false, err
	}
	// Whom the message concerns is worked out after the commit, by worker (docs/specification.md 3.14).
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, NotifyArgs{SpaceID: spaceID, MessageID: message.ID}, nil); err != nil {
		return openapi.Message{}, false, fmt.Errorf("queue notifications: %w", err)
	}
	if root != nil {
		if err := s.followReply(ctx, scope, *root, message, post.named, post.unread); err != nil {
			return openapi.Message{}, false, err
		}
	}
	if post.FromComposer {
		if err := draftSent(ctx, scope, draftPlace{conversationID: conversationID, threadRootID: post.ThreadRootID}); err != nil {
			return openapi.Message{}, false, err
		}
	}
	if place, passes := passesOnly(message, via); passes {
		err = scope.Queries.PassOwnMessage(ctx, dbgen.PassOwnMessageParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, Seq: place, ExpiredSeq: conversation.ExpiredSeq,
		})
		if err != nil {
			return openapi.Message{}, false, fmt.Errorf("pass own message: %w", err)
		}
	} else if root == nil && !post.unread {
		// Whoever says something has read what came before.
		err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
			SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: seq,
		})
		if err != nil {
			return openapi.Message{}, false, fmt.Errorf("set read state: %w", err)
		}
	}
	result, err := s.show(ctx, scope, message)
	if err != nil {
		return openapi.Message{}, false, err
	}
	change := messageChange{occurred: tenant.MessageCreated, mentioned: post.named.members}
	if post.SelfDeleting != nil {
		// Whom the text names, it says to nobody but them: no address outside hears it.
		change.mentioned = nil
	}
	if err := s.emitMessage(ctx, scope, openapi.MessageCreated, result, change); err != nil {
		return openapi.Message{}, false, err
	}
	if root != nil {
		if err := s.threadMoved(ctx, scope, *root); err != nil {
			return openapi.Message{}, false, err
		}
	}
	return result, true, nil
}

// passesOnly reports whether the read state of the sender in the conversation moves past the message only where nothing
// before it was unread, and where the message stands there: what an application says, or somebody in a thread, tells
// nothing about what they have read in the conversation.
func passesOnly(message dbgen.Message, via *string) (int64, bool) {
	if message.ConversationSeq != nil {
		return *message.ConversationSeq, true
	}
	return message.Seq, message.ThreadRootID == nil && via != nil
}

// emitMessage tells the conversation about a message. The event goes to everybody there: what the message
// is to the acting member alone (their own reactions, their own acknowledgement) stays out of it.
func (s *Service) emitMessage(ctx context.Context, scope *tenant.Scope, kind openapi.MessageEventType, message openapi.Message, change messageChange) error {
	if !scope.Member.SeesWholeSpace() {
		// What a guest gets back names only whom they see. The event is everybody's in the conversation, and
		// their browsers put it in place of what they hold: it is built anew, as nobody in particular reads it.
		row, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: message.ConversationId, ID: message.Id})
		if err != nil {
			return fmt.Errorf("load message for its event: %w", err)
		}
		views, err := s.presentTo(ctx, scope, []dbgen.Message{row}, false)
		if err != nil {
			return err
		}
		message = views[0]
	}
	reactions := make([]openapi.Reaction, 0, len(message.Reactions))
	for _, entry := range message.Reactions {
		reactions = append(reactions, openapi.Reaction{Emoji: entry.Emoji, Count: entry.Count})
	}
	message.Reactions = reactions
	if message.Acknowledgement != nil {
		message.Acknowledgement = &openapi.MessageAcknowledgement{Count: message.Acknowledgement.Count}
	}
	if err := narrowToEveryoneIn(ctx, scope, &message); err != nil {
		return err
	}
	scope.Emit(events.ToConversation(scope.Space.ID, message.ConversationId), openapi.MessageEvent{
		Type: kind, SpaceId: scope.Space.ID, ConversationId: message.ConversationId, Message: message,
		Reaction: change.reaction, Acknowledgement: change.acknowledgement, Pin: change.pin,
	})
	if change.occurred != "" {
		occurrence := tenant.Occurrence{
			Kind: change.occurred, SpaceID: scope.Space.ID, ConversationID: message.ConversationId, MessageID: message.Id,
			Mentioned: change.mentioned, Actor: scope.Member.ID,
		}
		if change.occurred == tenant.MessageCreated {
			// Whoever wrote it did it: the answer of a custom command is its bot's, though the person who ran it acts.
			occurrence.Actor = message.Author.Id
		}
		if change.actor != uuid.Nil {
			occurrence.Actor = change.actor
		}
		if change.reaction != nil {
			occurrence.MemberID, occurrence.Emoji = change.reaction.MemberId, change.reaction.Emoji
		}
		scope.Outbox.Occur(occurrence)
	}
	if change.acknowledgement != nil {
		// The copy in the other space of a shared conversation asks nobody to acknowledge it: there is nothing to copy.
		return nil
	}
	// What changes about a message of a shared conversation reaches the other space's copy as well (5.14).
	return s.shareMessage(ctx, scope, message.ConversationId, message.Id)
}

// narrowToEveryoneIn narrows the mentions of a message that goes to everybody in its conversation to what any
// of them may see: the members of the conversation and no group, and so the status its author gave themselves, which a
// guest does not get of somebody who has left. It does so whether or not a guest belongs
// to the conversation now: a guest may be let in between this transaction and the publication of its event,
// and a reaction, which locks only its message, does not wait for that (ARCHITECTURE.md). Whoever reads the message
// anew gets the names they may see (present); the client resolves the rest from the text
// (docs/specification.md 5.8).
func narrowToEveryoneIn(ctx context.Context, scope *tenant.Scope, message *openapi.Message) error {
	message.GroupMentions = []openapi.GroupRef{}
	mentions := []*[]openapi.MemberRef{&message.Mentions}
	if message.ConversationPlace != nil {
		// A copy: the answer to the request keeps what its reader may see.
		place := *message.ConversationPlace
		place.Root.GroupMentions = []openapi.GroupRef{}
		message.ConversationPlace = &place
		mentions = append(mentions, &place.Root.Mentions)
	}
	if message.Forwarded != nil {
		// Nor does the event say where the original stands: not everybody here can read it there.
		forwarded := *message.Forwarded
		forwarded.Origin, forwarded.GroupMentions = nil, []openapi.GroupRef{}
		message.Forwarded = &forwarded
		mentions = append(mentions, &forwarded.Mentions)
	}
	var ids []uuid.UUID
	for _, refs := range mentions {
		for _, ref := range *refs {
			ids = append(ids, ref.Id)
		}
	}
	if message.Author.CustomStatus != nil {
		ids = append(ids, message.Author.Id)
	}
	if len(ids) == 0 {
		return nil
	}
	inside, err := scope.Queries.ListMembersAmong(ctx, dbgen.ListMembersAmongParams{
		SpaceID: scope.Space.ID, ConversationID: message.ConversationId, Ids: ids,
	})
	if err != nil {
		return fmt.Errorf("check members of conversation: %w", err)
	}
	for _, refs := range mentions {
		kept := make([]openapi.MemberRef, 0, len(*refs))
		for _, ref := range *refs {
			if slices.Contains(inside, ref.Id) {
				kept = append(kept, ref)
			}
		}
		*refs = kept
	}
	if !slices.Contains(inside, message.Author.Id) {
		message.Author.CustomStatus = nil
	}
	return nil
}

// GetMessage returns one message. A deleted one is gone: only the history still shows where it stood.
func (s *Service) GetMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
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

// UpdateMessage changes the text of a message of one's own and keeps what it said before for its author.
func (s *Service) UpdateMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID, body openapi.MessageUpdate) (openapi.Message, error) {
	// Whether the text may be empty depends on the message: one with files needs none.
	fields := &validate.Fields{}
	text := fields.Text("body", body.Body, 0, MaxMessageLength)
	if err := fields.Err(); err != nil {
		return openapi.Message{}, err
	}
	named := mentionsIn(text)
	var result openapi.Message
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.Message{}
		// What a bot wrote has no history: nobody could read it.
		if !who.IsBot() {
			if err := holdAuthor(ctx, scope); err != nil {
				return err
			}
		}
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
		// The entry of a call is written by the server and has no text to edit (docs/specification.md 3.29).
		if !scope.Member.CanEditMessage(message.AuthorID) || message.Kind == string(openapi.CallEntry) {
			return apierror.Forbidden()
		}
		if err := notSelfDeleting(ctx, scope, message); err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if err := checkEditing(ctx, scope, conversation, message); err != nil {
			return err
		}
		if text == "" {
			files, err := scope.Queries.CountAttachments(ctx, dbgen.CountAttachmentsParams{SpaceID: spaceID, MessageID: &messageID})
			if err != nil {
				return fmt.Errorf("count attachments: %w", err)
			}
			if files == 0 {
				// What it forwards stands without a comment as well, also once the original is gone.
				carried, err := forwardOf(ctx, scope, messageID)
				if err != nil {
					return err
				}
				if carried == nil {
					return invalidField("body", apierror.FieldRequired)
				}
			}
		}
		// Saving the text as it stands is no edit: the message keeps looking untouched and nobody hears of it.
		changed := message.Body != text
		before := mentionsIn(message.Body)
		var allowed mentioned
		if changed {
			if allowed, err = mayMention(ctx, scope, conversation, named, nil); err != nil {
				return err
			}
			if !who.IsBot() {
				if err := keepVersion(ctx, scope, message); err != nil {
					return err
				}
			}
			if message, err = s.rewrite(ctx, scope, messageID, text, scope.Via, allowed, before); err != nil {
				return err
			}
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return s.announceRewrite(ctx, scope, message, result, allowed, before, uuid.Nil)
	})
	return result, err
}

// renotify settles what an edit changes about notifications (docs/specification.md 3.14): whom it no
// longer names or addresses loses the notification only the mention gave them, and so does who was notified by a word
// the text no longer says; whom it names anew is notified by a job after the commit. <@channel>, <@here> and words
// added by an edit notify nobody.
func (s *Service) renotify(ctx context.Context, scope *tenant.Scope, message dbgen.Message, before, after mentioned) error {
	phrases := phrasesIn(message.Body)
	gone, err := noLongerSaid(ctx, scope, message, phrases)
	if err != nil {
		return err
	}
	err = scope.Queries.SettleNotificationsAfterEdit(ctx, dbgen.SettleNotificationsAfterEditParams{
		SpaceID: message.SpaceID, MessageID: message.ID, Everyone: after.everyone,
		// The arrays go to the query: an empty one must not be null.
		NamedIds: append([]uuid.UUID{}, after.members...), Phrases: phrases, Gone: gone,
		MentionsDropped: len(without(before.members, after.members)) > 0 || (before.everyone && !after.everyone),
	})
	if err != nil {
		return fmt.Errorf("settle notifications of an edited message: %w", err)
	}
	added := without(after.members, before.members)
	if len(added) == 0 {
		return nil
	}
	_, err = s.jobs.InsertTx(ctx, scope.Tx, NotifyNamedArgs{SpaceID: message.SpaceID, MessageID: message.ID, MemberIDs: added}, nil)
	if err != nil {
		return fmt.Errorf("queue notifications of new mentions: %w", err)
	}
	return nil
}

// DeleteMessage deletes a message: one's own, or anybody's for those who moderate messages. The text is
// gone at once; the row stays without it, so that the sequence of the conversation keeps no gap.
func (s *Service) DeleteMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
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
		deleted, pin, err := s.erase(ctx, scope, messageID)
		if err != nil {
			return err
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
		return s.announceErased(ctx, scope, deleted, pin, uuid.Nil)
	})
}

// erase deletes a message whose lock the caller holds, after whatever checks its path makes: the text is gone at
// once, and with it what hung on it, the copies in messages that forward it included (docs/specification.md 3.32). It
// returns the message as it is now and the pin it lost, if any.
func (s *Service) erase(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (dbgen.Message, *openapi.PinChange, error) {
	spaceID := scope.Space.ID
	deleted, err := scope.Queries.MarkMessageDeleted(ctx, dbgen.MarkMessageDeletedParams{SpaceID: spaceID, ID: messageID})
	if err != nil {
		return deleted, nil, fmt.Errorf("delete message: %w", err)
	}
	copies, later, err := lockForwardsOf(ctx, scope, messageID)
	if err != nil {
		return deleted, nil, err
	}
	cleared, err := clearForwards(ctx, scope, copies)
	if err != nil {
		return deleted, nil, err
	}
	// The text of one that deletes itself stands apart, with who has opened it.
	if err := dropSelfDeleting(ctx, scope, messageID); err != nil {
		return deleted, nil, err
	}
	// So does what it forwarded itself.
	if err := scope.Queries.DeleteForward(ctx, dbgen.DeleteForwardParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
		return deleted, nil, fmt.Errorf("remove what the message forwarded: %w", err)
	}
	// With the text goes what hung on it: nobody is mentioned by a message that says nothing.
	if err := recordMentions(ctx, scope, deleted, mentioned{}, &mentioned{}); err != nil {
		return deleted, nil, err
	}
	if err := scope.Queries.DeleteReactionsOfMessage(ctx, dbgen.DeleteReactionsOfMessageParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
		return deleted, nil, fmt.Errorf("clear reactions: %w", err)
	}
	// And its buttons: whatever waited for a choice hears that none will come.
	if err := s.eraseActions(ctx, scope, messageID); err != nil {
		return deleted, nil, err
	}
	pin, err := unpinDeleted(ctx, scope, deleted)
	if err != nil {
		return deleted, nil, err
	}
	if err := scope.Queries.RemoveFromSearch(ctx, dbgen.RemoveFromSearchParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
		return deleted, nil, fmt.Errorf("remove from search index: %w", err)
	}
	if err := queueForIndex(ctx, scope, s.jobs, []uuid.UUID{messageID}); err != nil {
		return deleted, nil, err
	}
	// So are the previews of its links, which say what the text linked to.
	if err := s.removePreviews(ctx, scope, cleared, messageID); err != nil {
		return deleted, nil, err
	}
	// Its files are gone for everybody at once, with those of its copies; their objects stay for a while
	// (DeletedFileRetention).
	if err := scope.Queries.MarkFilesOfMessagesDeleted(ctx, dbgen.MarkFilesOfMessagesDeletedParams{SpaceID: spaceID, MessageIds: append(idsOf(cleared), messageID)}); err != nil {
		return deleted, nil, fmt.Errorf("delete files of message: %w", err)
	}
	// Whoever saved it has nothing left to come back to.
	saved, err := scope.Queries.DeleteSavedMessagesOfMessage(ctx, dbgen.DeleteSavedMessagesOfMessageParams{SpaceID: spaceID, MessageID: messageID})
	if err != nil {
		return deleted, nil, fmt.Errorf("remove saved entries: %w", err)
	}
	if err := s.savedGone(ctx, scope.Tx, scope.Outbox, spaceID, saved); err != nil {
		return deleted, nil, err
	}
	if err := scope.Queries.DeleteNotificationsOfMessage(ctx, dbgen.DeleteNotificationsOfMessageParams{SpaceID: spaceID, MessageID: messageID}); err != nil {
		return deleted, nil, fmt.Errorf("remove notifications: %w", err)
	}
	if later {
		if err := s.clearLater(ctx, scope.Tx, ForwardsClearArgs{SpaceID: spaceID, MessageID: &messageID}); err != nil {
			return deleted, nil, err
		}
	}
	return deleted, pin, s.announceForwards(ctx, scope, cleared)
}

// announceErased tells the conversation, and the bots that hear of it (3.26), that a message is gone. actor is who did
// it where no member of this space acts (a copy, 5.14); uuid.Nil leaves it to the acting member.
func (s *Service) announceErased(ctx context.Context, scope *tenant.Scope, deleted dbgen.Message, pin *openapi.PinChange, actor uuid.UUID) error {
	shown, err := s.show(ctx, scope, deleted)
	if err != nil {
		return err
	}
	return s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{pin: pin, occurred: tenant.MessageDeleted, actor: actor})
}

// rewrite stores the new text of a message whose lock the caller holds, after whatever checks its path makes, with
// whom it mentions now and before. via is the application the edit came through; nil leaves the message the one it has.
func (s *Service) rewrite(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, text string, via *string, named, before mentioned) (dbgen.Message, error) {
	message, err := scope.Queries.UpdateMessageBody(ctx, dbgen.UpdateMessageBodyParams{SpaceID: scope.Space.ID, ID: messageID, Body: text, Via: via})
	if err != nil {
		return message, fmt.Errorf("update message: %w", err)
	}
	if err := recordMentions(ctx, scope, message, named, &before); err != nil {
		return message, err
	}
	if err := recordEmojiUses(ctx, scope, message); err != nil {
		return message, err
	}
	if err := s.index(ctx, scope, message); err != nil {
		return message, err
	}
	// Previews of links that are gone go, new links get theirs.
	forwarded, err := forwardedText(ctx, scope, message.ID)
	if err != nil {
		return message, err
	}
	if err := s.notePreviews(ctx, scope, message, forwarded, false); err != nil {
		return message, err
	}
	return message, nil
}

// announceRewrite tells the conversation, and the bots that hear of it (3.26), about a new text and settles what
// follows for those it mentions now or mentioned before. shown is the message as the API hands it out; actor is as for
// announceErased.
func (s *Service) announceRewrite(ctx context.Context, scope *tenant.Scope, message dbgen.Message, shown openapi.Message, named, before mentioned, actor uuid.UUID) error {
	err := s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{
		occurred: tenant.MessageChanged, mentioned: without(named.members, before.members), actor: actor,
	})
	if err != nil {
		return err
	}
	if err := s.renotify(ctx, scope, message, before, named); err != nil {
		return err
	}
	if message.ThreadRootID != nil {
		// Whoever an answer mentions from now on follows its thread.
		if err := s.followMentioned(ctx, scope, message, named, before); err != nil || message.ConversationSeq == nil {
			return err
		}
	}
	return mentionCountsChanged(ctx, scope, message, before, named)
}
