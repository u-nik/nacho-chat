package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A channel with years of messages takes a while to remove.
const purgeTimeout = 10 * time.Minute

// PurgeArgs removes a deleted channel for good, with its members and everything said in it. api inserts
// the job in the transaction that deletes the channel; from then on nobody sees it.
type PurgeArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	ConversationID uuid.UUID `json:"conversationId"`
}

func (PurgeArgs) Kind() string { return "conversation_purge" }

func (PurgeArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type PurgeWorker struct {
	river.WorkerDefaults[PurgeArgs]
	tenants *tenant.Tenants
}

func NewPurgeWorker(tenants *tenant.Tenants) *PurgeWorker {
	return &PurgeWorker{tenants: tenants}
}

func (w *PurgeWorker) Timeout(*river.Job[PurgeArgs]) time.Duration {
	return purgeTimeout
}

func (w *PurgeWorker) Work(ctx context.Context, job *river.Job[PurgeArgs]) error {
	args := job.Args
	err := w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, purgeTimeout); err != nil {
			return err
		}
		// The channel, then its messages, in the order every transaction locks them. A link preview job that
		// shows a picture on one of them at this moment holds its message and is waited for: the statement
		// that notes the pictures below then sees what it stored.
		err := scope.Queries.LockDeletedConversation(ctx, dbgen.LockDeletedConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if err != nil {
			return fmt.Errorf("lock channel: %w", err)
		}
		err = scope.Queries.LockMessagesOfConversation(ctx, dbgen.LockMessagesOfConversationParams{SpaceID: args.SpaceID, ConversationID: args.ConversationID})
		if err != nil {
			return fmt.Errorf("lock messages of channel: %w", err)
		}
		// The previews go with their messages; their pictures stay for a while like the files.
		err = scope.Queries.NotePreviewImagesOfConversationRemoved(ctx, dbgen.NotePreviewImagesOfConversationRemovedParams{SpaceID: args.SpaceID, ConversationID: args.ConversationID})
		if err != nil {
			return fmt.Errorf("note pictures of previews of channel: %w", err)
		}
		// The files of the channel outlive it as deleted ones: their objects stay for a while, and the rows
		// say where they lie (DeletedFileRetention).
		err = scope.Queries.MarkFilesOfConversationDeleted(ctx, dbgen.MarkFilesOfConversationDeletedParams{SpaceID: args.SpaceID, ConversationID: &args.ConversationID})
		if err != nil {
			return fmt.Errorf("delete files of channel: %w", err)
		}
		// The statement only removes what is marked as deleted; running it twice removes nothing more.
		removed, err := scope.Queries.PurgeConversation(ctx, dbgen.PurgeConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if err != nil {
			return fmt.Errorf("remove channel: %w", err)
		}
		if removed > 0 {
			slog.InfoContext(ctx, "deleted channel removed for good", "spaceId", args.SpaceID, "conversationId", args.ConversationID)
		}
		return nil
	})
	// The space went first and took the channel with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
