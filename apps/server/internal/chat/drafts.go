package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Limits of drafts. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxDraftsPerMember = 200
	// MaxMentionsPerDraft is above what a message may name: whoever still writes may have named too many.
	MaxMentionsPerDraft = 100
)

const (
	// maxDraftMentionName is above the longest name of a member, a channel and a group.
	maxDraftMentionName = 100
	// maxDraftMentionAt is the end of the longest text in UTF-16 units: a character takes two at the most.
	maxDraftMentionAt = 2 * MaxMessageLength
	// maxDraftAge is how long ago a device may say a draft was changed: beyond that its clock is wrong.
	maxDraftAge = 365 * 24 * time.Hour
)

// draftPlace is where a draft belongs: in the composer of a conversation, or of a thread in it.
type draftPlace struct {
	conversationID uuid.UUID
	threadRootID   *uuid.UUID
}

// DraftChange says on which state of a draft a change was made, and when: so that the later one of two devices wins
// (docs/specification.md 3.7).
type DraftChange struct {
	// AgeMs is how many milliseconds ago the text was changed, by the clock of its device; nil for just now.
	AgeMs *int64
	// Replaces is the version of the draft the change goes on from, nil for none.
	Replaces *uuid.UUID
}

type draftCursor struct {
	ID uuid.UUID `json:"i"`
}

// draftChanged tells the member that the draft of a place is different now, or gone where version is nil. The event
// never carries the text (docs/specification.md 5.8).
func draftChanged(outbox *tenant.Outbox, spaceID, memberID uuid.UUID, place draftPlace, version *uuid.UUID) {
	outbox.Emit(events.ToMember(spaceID, memberID), openapi.DraftsChangedEvent{
		Type: openapi.DraftsChanged, SpaceId: spaceID, ConversationId: place.conversationID, ThreadRootId: place.threadRootID,
		Version: version,
	})
}

func draftView(row dbgen.Draft) (openapi.Draft, error) {
	mentions := []openapi.DraftMention{}
	if err := json.Unmarshal(row.Mentions, &mentions); err != nil {
		return openapi.Draft{}, fmt.Errorf("read mentions of draft: %w", err)
	}
	return openapi.Draft{
		ConversationId: row.ConversationID, ThreadRootId: row.ThreadRootID, Text: row.Text, Mentions: mentions,
		FileCount: int(row.FileCount), Version: row.Version, ChangedAt: row.ChangedAt,
	}, nil
}

// controls reports whether a text holds a control character that no message may hold either (validate.Fields.Text).
func controls(text string) bool {
	return strings.ContainsFunc(text, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' })
}

// checkDraft checks what a composer holds. Unlike the text of a message it is stored as it is, with the space around
// it: the places of its mentions count from its start, and whoever goes on writing finds it as they left it.
func checkDraft(body openapi.DraftUpdate) error {
	fields := &validate.Fields{}
	switch {
	case !utf8.ValidString(body.Text) || controls(body.Text):
		fields.Add("text", apierror.FieldInvalid)
	case strings.TrimSpace(body.Text) == "":
		fields.Add("text", apierror.FieldRequired)
	case utf8.RuneCountInString(body.Text) > MaxMessageLength:
		fields.Add("text", apierror.FieldTooLong)
	}
	valid := len(body.Mentions) <= MaxMentionsPerDraft && !slices.ContainsFunc(body.Mentions, func(mention openapi.DraftMention) bool {
		length := utf8.RuneCountInString(mention.Name)
		return !mention.Kind.Valid() || length == 0 || length > maxDraftMentionName || !utf8.ValidString(mention.Name) ||
			strings.ContainsFunc(mention.Name, unicode.IsControl) || mention.At < 0 || mention.At > maxDraftMentionAt
	})
	if !valid {
		fields.Add("mentions", apierror.FieldInvalid)
	}
	if body.FileCount < 0 || body.FileCount > MaxAttachmentsPerMessage {
		fields.Add("fileCount", apierror.FieldInvalid)
	}
	return fields.Err()
}

// changedAt is when the text was changed, by the clock of the server.
func (s *Service) changedAt(change DraftChange) (time.Time, error) {
	var age time.Duration
	if change.AgeMs != nil {
		if *change.AgeMs < 0 || *change.AgeMs > maxDraftAge.Milliseconds() {
			return time.Time{}, invalidField("ageMs", apierror.FieldInvalid)
		}
		age = time.Duration(*change.AgeMs) * time.Millisecond
	}
	return s.now().UTC().Add(-age).Truncate(time.Microsecond), nil
}

// yields reports whether a change made at changedAt leaves the stored draft as it is: another device changed it later,
// and the change does not go on from it. How long the requests of one device take must not decide, so a change that
// names the stored state always counts.
func yields(stored dbgen.Draft, change DraftChange, changedAt time.Time) bool {
	return stored.ChangedAt.After(changedAt) && (change.Replaces == nil || *change.Replaces != stored.Version)
}

// lockDraft returns the draft of the acting member at a place, and whether there is one.
func lockDraft(ctx context.Context, scope *tenant.Scope, place draftPlace) (dbgen.Draft, bool, error) {
	stored, err := scope.Queries.LockDraft(ctx, dbgen.LockDraftParams{
		SpaceID: scope.Space.ID, ConversationID: place.conversationID, MemberID: scope.Member.ID, ThreadRootID: place.threadRootID,
	})
	if isNoRows(err) {
		return stored, false, nil
	}
	if err != nil {
		return stored, false, fmt.Errorf("lock draft: %w", err)
	}
	return stored, true, nil
}

// PutDraft stores what the member has begun to write in a conversation, or with threadRootID in a thread of it, and
// returns the draft as it is stored now: that of another device where it was changed later.
func (s *Service) PutDraft(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, threadRootID *uuid.UUID, body openapi.DraftUpdate) (openapi.Draft, error) {
	if err := checkDraft(body); err != nil {
		return openapi.Draft{}, err
	}
	change := DraftChange{AgeMs: body.AgeMs, Replaces: body.Replaces}
	changedAt, err := s.changedAt(change)
	if err != nil {
		return openapi.Draft{}, err
	}
	mentions, err := json.Marshal(body.Mentions)
	if err != nil {
		return openapi.Draft{}, fmt.Errorf("write mentions of draft: %w", err)
	}
	if body.Mentions == nil {
		mentions = []byte("[]")
	}

	place := draftPlace{conversationID: conversationID, threadRootID: threadRootID}
	var result openapi.Draft
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result = openapi.Draft{}
		// One after the other per member: the limit holds, and a place gets one draft.
		if err := scope.Queries.LockDraftQuota(ctx, scope.Member.ID.String()); err != nil {
			return fmt.Errorf("line up for saving a draft: %w", err)
		}
		// The membership the draft goes with stays until the transaction ends.
		conversation, own, err := heldChannel(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if own == nil {
			return apierror.Forbidden()
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if threadRootID != nil {
			if err := replyRoot(ctx, scope, conversationID, *threadRootID); err != nil {
				return err
			}
		}
		// Nor are they removed from the space: that takes their drafts along, and one of this moment would stay behind.
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		version, err := uuid.NewRandom()
		if err != nil {
			return err
		}
		stored, found, err := lockDraft(ctx, scope, place)
		if err != nil {
			return err
		}
		if found {
			if result, err = draftView(stored); err != nil {
				return err
			}
			same := result.Text == body.Text && result.FileCount == body.FileCount && slices.Equal(result.Mentions, body.Mentions)
			if same || yields(stored, change, changedAt) {
				return nil
			}
			stored, err = scope.Queries.UpdateDraft(ctx, dbgen.UpdateDraftParams{
				SpaceID: spaceID, ID: stored.ID, Text: body.Text, Mentions: mentions, FileCount: int32(body.FileCount),
				Version: version, ChangedAt: changedAt,
			})
			if err != nil {
				return fmt.Errorf("change draft: %w", err)
			}
		} else {
			count, err := scope.Queries.CountDraftsOfMember(ctx, dbgen.CountDraftsOfMemberParams{SpaceID: spaceID, MemberID: scope.Member.ID})
			if err != nil {
				return fmt.Errorf("count drafts: %w", err)
			}
			if count >= MaxDraftsPerMember {
				return apierror.LimitReached("the member has as many drafts as allowed")
			}
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			stored, err = scope.Queries.CreateDraft(ctx, dbgen.CreateDraftParams{
				SpaceID: spaceID, ID: id, MemberID: scope.Member.ID, ConversationID: conversationID, ThreadRootID: threadRootID,
				Text: body.Text, Mentions: mentions, FileCount: int32(body.FileCount), Version: version, ChangedAt: changedAt,
			})
			if err != nil {
				return fmt.Errorf("store draft: %w", err)
			}
		}
		if result, err = draftView(stored); err != nil {
			return err
		}
		draftChanged(scope.Outbox, spaceID, scope.Member.ID, place, &stored.Version)
		return nil
	})
	return result, err
}

// DeleteDraft deletes the member's draft of a conversation, or with threadRootID of a thread in it. One that another
// device changed later stays and is returned.
func (s *Service) DeleteDraft(ctx context.Context, accountID, spaceID, conversationID uuid.UUID, threadRootID *uuid.UUID, change DraftChange) (*openapi.Draft, error) {
	changedAt, err := s.changedAt(change)
	if err != nil {
		return nil, err
	}
	place := draftPlace{conversationID: conversationID, threadRootID: threadRootID}
	var stays *openapi.Draft
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		stays = nil
		stored, found, err := lockDraft(ctx, scope, place)
		if err != nil {
			return err
		}
		if !found {
			return apierror.NotFound()
		}
		if yields(stored, change, changedAt) {
			view, err := draftView(stored)
			stays = &view
			return err
		}
		return removeDraft(ctx, scope, stored, place)
	})
	return stays, err
}

// removeDraft deletes a draft of the acting member that lockDraft has locked, and tells their devices.
func removeDraft(ctx context.Context, scope *tenant.Scope, stored dbgen.Draft, place draftPlace) error {
	if err := scope.Queries.DeleteDraft(ctx, dbgen.DeleteDraftParams{SpaceID: scope.Space.ID, ID: stored.ID}); err != nil {
		return fmt.Errorf("delete draft: %w", err)
	}
	draftChanged(scope.Outbox, scope.Space.ID, scope.Member.ID, place, nil)
	return nil
}

// draftSent deletes the draft whose text has just been stored as a message or as a scheduled one: whoever has said it
// has nothing left to finish. Sending is the last change, whichever device saved the draft before it. Only what a
// person sends from a composer does, not what an application says for them; a bot has no drafts.
func draftSent(ctx context.Context, scope *tenant.Scope, place draftPlace) error {
	if scope.Via != nil || scope.Member.Bot {
		return nil
	}
	stored, found, err := lockDraft(ctx, scope, place)
	if err != nil || !found {
		return err
	}
	return removeDraft(ctx, scope, stored, place)
}

// ListDrafts returns a page of the member's own drafts in the order they were begun.
func (s *Service) ListDrafts(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.DraftList, error) {
	list := openapi.DraftList{Items: []openapi.Draft{}}
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position draftCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.DraftList{Items: []openapi.Draft{}}
		rows, err := scope.Queries.ListDraftsOfMember(ctx, dbgen.ListDraftsOfMemberParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, After: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list drafts: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			view, err := draftView(row)
			if err != nil {
				return err
			}
			list.Items = append(list.Items, view)
		}
		if more {
			if list.NextCursor, err = page.Encode(draftCursor{ID: rows[len(rows)-1].ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// dropDraftsOfConversation deletes what was begun in a channel that is being deleted, and tells the authors.
func dropDraftsOfConversation(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, conversationID uuid.UUID) error {
	drafts, err := queries.DeleteDraftsOfConversation(ctx, dbgen.DeleteDraftsOfConversationParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("delete drafts of channel: %w", err)
	}
	for _, draft := range drafts {
		draftChanged(outbox, spaceID, draft.MemberID, draftPlace{conversationID: conversationID, threadRootID: draft.ThreadRootID}, nil)
	}
	return nil
}

// dropDraftsOfThreads deletes the replies that were begun in threads whose first message goes for good, and tells the
// authors. A draft keeps no message: that it stays would tell the others that somebody has one.
func dropDraftsOfThreads(ctx context.Context, scope *tenant.Scope, rootIDs []uuid.UUID) error {
	drafts, err := scope.Queries.DeleteDraftsOfThreads(ctx, dbgen.DeleteDraftsOfThreadsParams{SpaceID: scope.Space.ID, RootIds: rootIDs})
	if err != nil {
		return fmt.Errorf("delete drafts of threads: %w", err)
	}
	for _, draft := range drafts {
		draftChanged(scope.Outbox, scope.Space.ID, draft.MemberID, draftPlace{conversationID: draft.ConversationID, threadRootID: draft.ThreadRootID}, nil)
	}
	return nil
}
