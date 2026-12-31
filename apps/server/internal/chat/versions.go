package chat

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What a message of a person said before it was edited is kept for its author alone (docs/specification.md 3.7): every
// text it had, up to MaxVersionsPerMessage. The schema removes them with the text of a deleted message, whoever deletes
// it (migration 00104), and ForgetVersions with the account of the author.

// holdAuthor holds the account of the person who edits, so that its deletion waits for what the edit keeps. It comes
// before everything else the edit locks: what is kept refers to the account, and writing that would lock it only then.
func holdAuthor(ctx context.Context, scope *tenant.Scope) error {
	_, err := scope.Queries.HoldAuthor(ctx, scope.Member.AccountID)
	if isNoRows(err) {
		// Its deletion has begun since the sign-in was checked: the account is signed out.
		return apierror.Unauthenticated()
	}
	if err != nil {
		return fmt.Errorf("hold account of author: %w", err)
	}
	return nil
}

// keepVersion keeps what a message of whoever acts says before their edit replaces it. The caller holds their account
// (holdAuthor), and the message as it is until then.
func keepVersion(ctx context.Context, scope *tenant.Scope, message dbgen.Message) error {
	number, err := scope.Queries.KeepMessageVersion(ctx, dbgen.KeepMessageVersionParams{
		SpaceID: message.SpaceID, MessageID: message.ID, AccountID: scope.Member.AccountID, Body: message.Body, Via: message.Via, AppliedAt: saidSince(message),
	})
	if err != nil {
		return fmt.Errorf("keep what the message said: %w", err)
	}
	if number <= MaxVersionsPerMessage {
		return nil
	}
	// The first one stays, so of the others there is room for one less.
	err = scope.Queries.DropMessageVersions(ctx, dbgen.DropMessageVersionsParams{
		SpaceID: message.SpaceID, MessageID: message.ID, UpTo: number - MaxVersionsPerMessage + 1,
	})
	if err != nil {
		return fmt.Errorf("drop what the message said beyond the limit: %w", err)
	}
	return nil
}

// saidSince is since when a message says what it says now.
func saidSince(message dbgen.Message) time.Time {
	if message.EditedAt != nil {
		return *message.EditedAt
	}
	return message.CreatedAt
}

// ListMessageVersions returns every text of a message of one's own that is there, the newest first, which is what it
// says now. For everybody but its author there is no such list, whatever they may do with the message otherwise.
func (s *Service) ListMessageVersions(ctx context.Context, accountID, spaceID, conversationID, messageID uuid.UUID) (openapi.MessageVersionList, error) {
	var list openapi.MessageVersionList
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.MessageVersionList{Items: []openapi.MessageVersion{}, CustomEmoji: []openapi.CustomEmojiRef{}}
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		message, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: spaceID, ConversationID: conversationID, ID: messageID})
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !scope.Member.CanReadVersions(message.AuthorID)) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		rows, err := scope.Queries.ListMessageVersions(ctx, dbgen.ListMessageVersionsParams{SpaceID: spaceID, MessageID: messageID})
		if err != nil {
			return fmt.Errorf("list what the message said: %w", err)
		}
		if len(rows) == 0 {
			// Deleted, perhaps only a moment ago.
			return apierror.NotFound()
		}
		texts := make([]string, len(rows))
		for i, row := range rows {
			texts[i] = row.Body
			list.Items = append(list.Items, openapi.MessageVersion{
				Number: int(row.Number), Body: row.Body, Via: row.Via, AppliedAt: row.AppliedAt, Current: row.Current,
			})
		}
		list.OriginalKept = rows[len(rows)-1].AppliedAt.Equal(message.CreatedAt)
		// Whom and what the texts name is resolved as for a message that says all of them.
		message.Body = strings.Join(texts, "\n")
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		list.Mentions, list.GroupMentions = shown.Mentions, shown.GroupMentions
		for _, ref := range *shown.CustomEmoji {
			// Its reactions show their emoji elsewhere.
			if strings.Contains(message.Body, ref.Id.String()) {
				list.CustomEmoji = append(list.CustomEmoji, ref)
			}
		}
		return nil
	})
	return list, err
}

// ForgetVersions removes what the messages of an account said before, once the account is being deleted: the messages
// stay, and nobody could read it any more. No edit adds to it then (holdAuthor). The caller holds the Space and the
// channels of the member (MemberLeaving).
func (s *Service) ForgetVersions(ctx context.Context, change Change, accountID uuid.UUID) error {
	ids, err := change.Queries.LockMessagesWithVersions(ctx, dbgen.LockMessagesWithVersionsParams{SpaceID: change.SpaceID, AccountID: accountID})
	if err != nil {
		return fmt.Errorf("lock edited messages of account: %w", err)
	}
	if len(ids) == 0 {
		return nil
	}
	if err := change.Queries.DeleteVersionsOfAccount(ctx, dbgen.DeleteVersionsOfAccountParams{SpaceID: change.SpaceID, AccountID: accountID}); err != nil {
		return fmt.Errorf("forget what the messages of account said before: %w", err)
	}
	return nil
}
