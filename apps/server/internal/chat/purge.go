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

const (
	// PurgeBatch is how many messages outside threads one transaction of a job removes at most that removes a channel or a
	// space for good, with up to as many replies: its locks and what a failure takes back stay small, however large the
	// channel or the space is.
	PurgeBatch = 1000
	// PurgeTurn is how long such a job goes on before it lines up again behind the others of its queue
	// (queue.Maintenance), which with years of messages would wait for minutes otherwise.
	PurgeTurn = 20 * time.Second
	// purgeTimeout is what a run may take at most: a turn, and the last step, which removes the channel itself.
	purgeTimeout = 10 * time.Minute
)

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
	jobs    Inserter
	batch   int32
	turn    time.Duration
}

func NewPurgeWorker(tenants *tenant.Tenants, jobs Inserter) *PurgeWorker {
	return &PurgeWorker{tenants: tenants, jobs: jobs, batch: PurgeBatch, turn: PurgeTurn}
}

// WithBatches makes the worker remove that many messages per transaction and go on for that long; for tests of what
// happens between two batches.
func (w *PurgeWorker) WithBatches(size int32, turn time.Duration) *PurgeWorker {
	w.batch, w.turn = size, turn
	return w
}

func (w *PurgeWorker) Timeout(*river.Job[PurgeArgs]) time.Duration {
	return purgeTimeout
}

// Work removes the messages of the channel in batches and then the channel. Each batch is a transaction of its own: a
// run that is interrupted, or whose turn is over, has removed what it has removed, and the next one goes on behind it.
func (w *PurgeWorker) Work(ctx context.Context, job *river.Job[PurgeArgs]) error {
	args := job.Args
	purge := MessagePurge{Tenants: w.tenants, Jobs: w.jobs, SpaceID: args.SpaceID, ConversationID: &args.ConversationID, Batch: w.batch, Turn: w.turn}
	done, err := purge.Run(ctx)
	if err == nil && !done {
		return river.JobSnooze(0)
	}
	if err == nil {
		err = w.remove(ctx, args)
	}
	// The space went first and took the channel with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// remove removes the channel itself, once its messages are gone.
func (w *PurgeWorker) remove(ctx context.Context, args PurgeArgs) error {
	return w.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := db.AllowLonger(ctx, scope.Tx, purgeTimeout); err != nil {
			return err
		}
		if held, err := lockDeletedChannel(ctx, scope, args.ConversationID); err != nil || !held {
			return err
		}
		// The files of the channel outlive it as deleted ones: their objects stay for a while, and the rows
		// say where they lie (DeletedFileRetention). Those of its messages went with them.
		err := scope.Queries.MarkFilesOfConversationDeleted(ctx, dbgen.MarkFilesOfConversationDeletedParams{SpaceID: args.SpaceID, ConversationID: &args.ConversationID})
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
}

// lockDeletedChannel holds a deleted channel and reports whether there is one: it may be gone since an earlier run.
func lockDeletedChannel(ctx context.Context, scope *tenant.Scope, id uuid.UUID) (bool, error) {
	held, err := scope.Queries.LockDeletedConversation(ctx, dbgen.LockDeletedConversationParams{SpaceID: scope.Space.ID, ID: id})
	if err != nil {
		return false, fmt.Errorf("lock channel: %w", err)
	}
	return held > 0, nil
}

// MessagePurge removes the messages of a deleted channel, or of a space whose removal has begun, for good, and what
// hangs on them: the part of either removal that grows with what was said there. The schema refuses it anywhere else.
type MessagePurge struct {
	Tenants *tenant.Tenants
	// Jobs queues what takes the messages out of the search engine.
	Jobs    Inserter
	SpaceID uuid.UUID
	// ConversationID is the channel; nil for every conversation of the space.
	ConversationID *uuid.UUID
	// Batch and Turn are PurgeBatch and PurgeTurn.
	Batch int32
	Turn  time.Duration
}

// Run removes messages in batches, each in a transaction of its own, until none is left or the turn is over, and
// reports whether none is left. It keeps no note of how far it came: what is removed is gone, and the next run starts
// with what is left.
func (p MessagePurge) Run(ctx context.Context) (bool, error) {
	end := time.Now().Add(p.Turn)
	from := purgePosition{last: uuid.Max}
	if p.ConversationID != nil {
		from = purgePosition{conversation: *p.ConversationID, last: *p.ConversationID}
	}
	for {
		done, err := p.step(ctx, &from)
		if done || err != nil {
			return done, err
		}
		if !time.Now().Before(end) {
			return false, nil
		}
	}
}

// purgePosition is how far a run has come: the message outside threads it removed last, and the last conversation it
// goes to.
type purgePosition struct {
	conversation uuid.UUID
	seq          int64
	last         uuid.UUID
}

// step removes the next batch and reports whether there was none.
func (p MessagePurge) step(ctx context.Context, from *purgePosition) (bool, error) {
	var done bool
	var next purgePosition
	err := p.Tenants.InSpaceAsSystem(ctx, p.SpaceID, func(scope *tenant.Scope) error {
		done, next = false, *from
		// A batch takes a fraction of a second, but one the limit of the role breaks off would never get done.
		if err := db.AllowLonger(ctx, scope.Tx, purgeTimeout); err != nil {
			return err
		}
		if p.ConversationID != nil {
			// The channel, then its messages, in the order every transaction locks them.
			held, err := lockDeletedChannel(ctx, scope, *p.ConversationID)
			if err != nil || !held {
				done = !held
				return err
			}
		} else {
			// The space, then its messages. Nobody writes there any more, but the deletion of an account still takes its
			// member out, whose notifications and followed threads go with the messages as well, in another order.
			if err := scope.Lock(ctx); err != nil {
				return err
			}
			if scope.Space.PurgeStartedAt == nil {
				return errors.New("the removal of the space has not begun")
			}
		}
		roots, err := scope.Queries.ListMessagesToPurge(ctx, dbgen.ListMessagesToPurgeParams{
			SpaceID: p.SpaceID, AfterConversation: from.conversation, AfterSeq: from.seq, LastConversation: from.last, MaxRows: p.Batch,
		})
		if err != nil {
			return fmt.Errorf("list messages to remove: %w", err)
		}
		if len(roots) == 0 {
			done = true
			return nil
		}
		ids := make([]uuid.UUID, len(roots))
		for i, root := range roots {
			ids[i] = root.ID
		}
		// Replies go before what they answer: with a message, the database removes all of its replies in the same
		// transaction, and a thread can be longer than any batch.
		replies, err := scope.Queries.ListRepliesToPurge(ctx, dbgen.ListRepliesToPurgeParams{SpaceID: p.SpaceID, RootIds: ids, MaxRows: p.Batch})
		if err != nil {
			return fmt.Errorf("list replies to remove: %w", err)
		}
		if len(replies) < int(p.Batch) {
			ids = append(ids, replies...)
			last := roots[len(roots)-1]
			next.conversation, next.seq = last.ConversationID, last.Seq
		} else {
			ids = replies
		}
		if err := purgeMessages(ctx, scope, ids); err != nil {
			return err
		}
		return queueForIndex(ctx, scope, p.Jobs, ids)
	})
	if err != nil {
		return false, err
	}
	*from = next
	return done, nil
}

// purgeMessages removes messages for good. A link preview job that shows a picture on one of them at this moment holds
// its message and is waited for: the statement that notes the pictures then sees what it stored.
func purgeMessages(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) error {
	spaceID := scope.Space.ID
	if err := scope.Queries.LockMessagesToPurge(ctx, dbgen.LockMessagesToPurgeParams{SpaceID: spaceID, Ids: ids}); err != nil {
		return fmt.Errorf("lock messages: %w", err)
	}
	// The pictures of previews and files outlive their messages for a while, as they do when somebody deletes one.
	if err := scope.Queries.NotePreviewImagesOfMessagesRemoved(ctx, dbgen.NotePreviewImagesOfMessagesRemovedParams{SpaceID: spaceID, MessageIds: ids}); err != nil {
		return fmt.Errorf("note pictures of previews: %w", err)
	}
	if err := scope.Queries.MarkFilesOfMessagesDeleted(ctx, dbgen.MarkFilesOfMessagesDeletedParams{SpaceID: spaceID, MessageIds: ids}); err != nil {
		return fmt.Errorf("delete files of messages: %w", err)
	}
	if _, err := scope.Queries.PurgeMessages(ctx, dbgen.PurgeMessagesParams{SpaceID: spaceID, Ids: ids}); err != nil {
		return fmt.Errorf("remove messages: %w", err)
	}
	return nil
}
