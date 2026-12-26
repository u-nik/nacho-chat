package chat

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// conversationFileCursor is the position in the list of a conversation's files: the last entry of a page, by its message
// and its place there.
type conversationFileCursor struct {
	Message  uuid.UUID `json:"m"`
	Position int32     `json:"p"`
}

// ListConversationFiles returns a page of the files on the messages and replies of a conversation the member belongs to,
// the newest message first: only what everybody there can fetch (Downloadable), narrowed to images or to everything
// else, and to names that contain query, whatever the case.
func (s *Service) ListConversationFiles(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, params openapi.ListConversationFilesParams) (openapi.ConversationFileList, error) {
	var list openapi.ConversationFileList
	size, err := page.Limit(params.Limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any message.
	position := conversationFileCursor{Message: uuid.Max}
	if err := page.Decode(params.Cursor, &position); err != nil {
		return list, err
	}
	var images *bool
	if params.Kind != nil {
		if !params.Kind.Valid() {
			return list, invalidField("kind", apierror.FieldInvalid)
		}
		only := *params.Kind == openapi.FileKindImage
		images = &only
	}
	search := ""
	if query := params.Query; query != nil {
		if !utf8.ValidString(*query) || strings.ContainsRune(*query, 0) || utf8.RuneCountInString(*query) > MaxFileNameLength {
			return list, invalidField("query", apierror.FieldInvalid)
		}
		search = strings.TrimSpace(*query)
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ConversationFileList{Items: []openapi.ConversationFile{}}
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		rows, err := scope.Queries.ListFilesOfConversation(ctx, dbgen.ListFilesOfConversationParams{
			SpaceID: spaceID, ConversationID: &conversationID, BeforeMessage: position.Message, AfterPosition: position.Position,
			Images: images, Search: search, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list files of conversation: %w", err)
		}
		rows, more := page.Next(rows, size)
		var authorIDs []uuid.UUID
		for _, row := range rows {
			if !slices.Contains(authorIDs, row.AuthorID) {
				authorIDs = append(authorIDs, row.AuthorID)
			}
		}
		authors, err := MemberRefs(ctx, scope, authorIDs)
		if err != nil {
			return err
		}
		for _, row := range rows {
			list.Items = append(list.Items, openapi.ConversationFile{
				File: fileView(spaceID, row.File), MessageId: *row.File.MessageID, ThreadRootId: row.ThreadRootID,
				Author: authors[row.AuthorID], SentAt: row.SentAt,
			})
		}
		if more {
			last := rows[len(rows)-1].File
			next := conversationFileCursor{Message: *last.MessageID}
			if last.Position != nil {
				next.Position = *last.Position
			}
			if list.NextCursor, err = page.Encode(next); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}
