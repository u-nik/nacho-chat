package chat

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// AcknowledgementUndoMinutes is for how long a member can take back that they have acknowledged a message. Clients read
// it from x-limits of openapi/openapi.yaml; a test keeps both in step.
const AcknowledgementUndoMinutes = 5

const acknowledgementUndo = AcknowledgementUndoMinutes * time.Minute

// The priority of a message and the request to acknowledge it (docs/specification.md 3.7) are chosen when it is sent and
// never change. Neither has a say in whom the message notifies. An acknowledgement is a click: it moves no read state,
// and like a reaction it locks the message alone. The schema removes those of a deleted message, whoever deletes it
// (migration 00108).

// checkPriority checks what a post asks for with its priority and its request: a reply takes neither, and a message that
// deletes itself no request, because opening it says as much.
func checkPriority(fields *validate.Fields, post Post) {
	switch {
	case post.Priority == nil:
	case post.ThreadRootID != nil:
		fields.Add("priority", apierror.FieldNotAllowed)
	case !post.Priority.Valid():
		fields.Add("priority", apierror.FieldInvalid)
	}
	if post.AcknowledgementRequested && (post.ThreadRootID != nil || post.SelfDeleting != nil) {
		fields.Add("acknowledgementRequested", apierror.FieldNotAllowed)
	}
}

// marksForbidden reports whether a connected application sends the post with a priority or a request: only people and
// bots do.
func marksForbidden(scope *tenant.Scope, post Post) bool {
	return scope.Via != nil && (post.Priority != nil || post.AcknowledgementRequested)
}

// acknowledgementsOf returns, for those of the messages that ask to be acknowledged, how many members have and whether
// the acting member has.
func acknowledgementsOf(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]openapi.MessageAcknowledgement, error) {
	views := map[uuid.UUID]openapi.MessageAcknowledgement{}
	var asking []uuid.UUID
	for _, message := range messages {
		if message.AcknowledgementRequested {
			acknowledged := false
			views[message.ID] = openapi.MessageAcknowledgement{Acknowledged: &acknowledged}
			asking = append(asking, message.ID)
		}
	}
	if len(asking) == 0 {
		return views, nil
	}
	rows, err := scope.Queries.SummarizeAcknowledgements(ctx, dbgen.SummarizeAcknowledgementsParams{
		SpaceID: scope.Space.ID, MessageIds: asking, MemberID: scope.Member.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("load acknowledgements: %w", err)
	}
	for _, row := range rows {
		acknowledged := row.OwnAt != nil
		views[row.MessageID] = openapi.MessageAcknowledgement{Count: row.Count, Acknowledged: &acknowledged, AcknowledgedAt: row.OwnAt}
	}
	return views, nil
}

// acknowledge runs change on a message that asks to be acknowledged and tells the conversation if it changed something.
// change gets the time at which the acting member acknowledged the message, nil if they have not, and returns what the
// event says; nil if everything stays as it is.
func (s *Service) acknowledge(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID,
	change func(scope *tenant.Scope, given *time.Time) (*openapi.AcknowledgementChange, error)) (openapi.Message, error) {
	var result openapi.Message
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.Message{}
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		message, err := lockMessage(ctx, scope, conversationID, messageID)
		if err != nil {
			return err
		}
		switch {
		case message.DeletedAt != nil:
			return apierror.NotFound()
		case message.AuthorID == scope.Member.ID:
			return apierror.Forbidden()
		case !message.AcknowledgementRequested:
			return apierror.AcknowledgementNotRequested()
		case conversation.ArchivedAt != nil:
			return apierror.ConversationArchived()
		}
		var given *time.Time
		at, err := scope.Queries.GetAcknowledgement(ctx, dbgen.GetAcknowledgementParams{SpaceID: spaceID, MessageID: messageID, MemberID: scope.Member.ID})
		switch {
		case err == nil:
			given = &at
		case !isNoRows(err):
			return fmt.Errorf("look up acknowledgement: %w", err)
		}
		changed, err := change(scope, given)
		if err != nil {
			return err
		}
		if changed != nil {
			if message, err = scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: messageID}); err != nil {
				return fmt.Errorf("count change of message: %w", err)
			}
		}
		if result, err = s.show(ctx, scope, message); err != nil {
			return err
		}
		if changed == nil {
			return nil
		}
		return s.emitMessage(ctx, scope, openapi.MessageUpdated, result, messageChange{acknowledgement: changed})
	})
	return result, err
}

// Acknowledge confirms a message that asks for it, for a person of the conversation other than its author. Whoever has
// already acknowledged it gets the message as it is, with the first time.
func (s *Service) Acknowledge(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.Message, error) {
	return s.acknowledge(ctx, accountID, spaceID, conversationID, messageID, func(scope *tenant.Scope, given *time.Time) (*openapi.AcknowledgementChange, error) {
		if given != nil {
			return nil, nil
		}
		at, err := scope.Queries.AddAcknowledgement(ctx, dbgen.AddAcknowledgementParams{SpaceID: spaceID, MessageID: messageID, MemberID: scope.Member.ID})
		if err != nil {
			return nil, fmt.Errorf("store acknowledgement: %w", err)
		}
		return &openapi.AcknowledgementChange{MemberId: scope.Member.ID, Added: true, AcknowledgedAt: &at}, nil
	})
}

// TakeBackAcknowledgement undoes a click by mistake, for AcknowledgementUndoMinutes. Whoever has not acknowledged the
// message changes nothing.
func (s *Service) TakeBackAcknowledgement(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) error {
	_, err := s.acknowledge(ctx, accountID, spaceID, conversationID, messageID, func(scope *tenant.Scope, given *time.Time) (*openapi.AcknowledgementChange, error) {
		if given == nil {
			return nil, nil
		}
		if s.now().After(given.Add(acknowledgementUndo)) {
			return nil, apierror.AcknowledgementFinal()
		}
		err := scope.Queries.RemoveAcknowledgement(ctx, dbgen.RemoveAcknowledgementParams{SpaceID: spaceID, MessageID: messageID, MemberID: scope.Member.ID})
		if err != nil {
			return nil, fmt.Errorf("take back acknowledgement: %w", err)
		}
		return &openapi.AcknowledgementChange{MemberId: scope.Member.ID, Added: false}, nil
	})
	return err
}

// acknowledgementCursor is the last entry of a page: who acknowledged goes by the time, who has not by the name.
type acknowledgementCursor struct {
	At     time.Time `json:"t"`
	Name   string    `json:"n"`
	Member uuid.UUID `json:"m"`
}

// ListAcknowledgements returns a page of who has acknowledged a message, in the order they did, or of who has not: the
// active people of the conversation as it is now, by name. A message that asks for nothing has neither.
func (s *Service) ListAcknowledgements(ctx context.Context, who tenant.Principal, spaceID, conversationID, messageID uuid.UUID,
	state openapi.AcknowledgementState, cursor *string, limit *int) (openapi.AcknowledgementList, error) {
	var list openapi.AcknowledgementList
	if !state.Valid() {
		return list, invalidField("state", apierror.FieldInvalid)
	}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position acknowledgementCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes neither text with a zero byte nor a year beyond its range; a cursor the server
	// handed out has neither.
	if year := position.At.Year(); strings.ContainsRune(position.Name, 0) || year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.AcknowledgementList{Items: []openapi.MemberAcknowledgement{}}
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		if !message.AcknowledgementRequested {
			return nil
		}
		if state == openapi.Missing {
			return missingAcknowledgements(ctx, scope, message, position, size, &list)
		}
		return givenAcknowledgements(ctx, scope, message, position, size, &list)
	})
	return list, err
}

func givenAcknowledgements(ctx context.Context, scope *tenant.Scope, message dbgen.Message, position acknowledgementCursor, size int, list *openapi.AcknowledgementList) error {
	rows, err := scope.Queries.ListAcknowledgements(ctx, dbgen.ListAcknowledgementsParams{
		SpaceID: scope.Space.ID, MessageID: message.ID, AfterAt: position.At, AfterMember: position.Member, MaxRows: int32(size + 1),
	})
	if err != nil {
		return fmt.Errorf("list acknowledgements: %w", err)
	}
	rows, more := page.Next(rows, size)
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	seen, err := seenMembers(ctx, scope, ids)
	if err != nil {
		return err
	}
	for _, row := range rows {
		avatar := row.AvatarID
		if !seen[row.ID] {
			// As in the history: a guest gets no picture of a member they do not see.
			avatar = nil
		}
		list.Items = append(list.Items, openapi.MemberAcknowledgement{
			Member:         memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.Role, avatar, row.ExternalSpace),
			AcknowledgedAt: &row.AcknowledgedAt,
		})
	}
	if more {
		last := rows[len(rows)-1]
		list.NextCursor, err = page.Encode(acknowledgementCursor{At: last.AcknowledgedAt, Member: last.ID})
	}
	return err
}

// missingAcknowledgements names only who belongs to the conversation now: whoever reads the list sees them there anyway.
func missingAcknowledgements(ctx context.Context, scope *tenant.Scope, message dbgen.Message, position acknowledgementCursor, size int, list *openapi.AcknowledgementList) error {
	rows, err := scope.Queries.ListMissingAcknowledgements(ctx, dbgen.ListMissingAcknowledgementsParams{
		SpaceID: scope.Space.ID, ConversationID: message.ConversationID, MessageID: message.ID, AuthorID: message.AuthorID,
		AfterName: position.Name, AfterID: position.Member, MaxRows: int32(size + 1),
	})
	if err != nil {
		return fmt.Errorf("list missing acknowledgements: %w", err)
	}
	rows, more := page.Next(rows, size)
	for _, row := range rows {
		list.Items = append(list.Items, openapi.MemberAcknowledgement{
			Member: memberRef(scope.Space.ID, row.ID, row.Kind, row.Name, row.Status, row.Role, row.AvatarID, row.ExternalSpace),
		})
	}
	if more {
		last := rows[len(rows)-1]
		list.NextCursor, err = page.Encode(acknowledgementCursor{Name: last.SortName, Member: last.ID})
	}
	return err
}
