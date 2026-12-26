package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// ReactionKeysInterval is how often worker looks for reactions that carry no key or no author of their message yet.
	ReactionKeysInterval = 15 * time.Minute
	reactionKeysBatch    = 500
	// reactionKeysRounds bounds how much of a space one run writes; what is left follows in the next.
	reactionKeysRounds  = 100
	reactionKeysSpaces  = 100
	reactionKeysTimeout = 10 * time.Minute
)

// mergeReactions gives the reactions of messages their key (validate.EmojiKey) and merges what two spellings
// of an emoji kept apart on a message: every reaction takes the spelling that arrived first, and a member who
// gave both keeps the earlier. The caller holds the messages locked.
//
// Nobody sees a difference: the queries that show reactions read rows without a key the same way
// (SummarizeReactions, ListReactions). So this changes no revision and tells nobody.
func mergeReactions(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, messageIDs []uuid.UUID) error {
	if _, err := queries.DropRepeatedReactions(ctx, dbgen.DropRepeatedReactionsParams{SpaceID: spaceID, MessageIds: messageIDs}); err != nil {
		return fmt.Errorf("drop repeated reactions: %w", err)
	}
	if _, err := queries.KeyReactions(ctx, dbgen.KeyReactionsParams{SpaceID: spaceID, MessageIds: messageIDs}); err != nil {
		return fmt.Errorf("write keys of reactions: %w", err)
	}
	return nil
}

// keyReactions merges the reactions of a space that carry no key yet (mergeReactions) and writes the author of the
// message into those that lack it and are young enough for the activity (ListActivity), a batch of messages
// per transaction in the order of their ids. It returns how many messages it wrote; what rounds batches do
// not reach is left for the next run.
//
// The batch locks its messages in the order of their ids, without their conversations, as the jobs of the
// search index do (indexSpace). Whoever reacts holds one message and nothing after it, so the two wait for
// each other in turn, never in a circle.
func (s *Service) keyReactions(ctx context.Context, spaceID uuid.UUID, rounds int) (int, error) {
	written := 0
	after := uuid.Nil
	for range rounds {
		var listed, batch []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			listed, batch = nil, nil
			var err error
			listed, err = scope.Queries.ListMessagesWithUnkeyedReactions(ctx, dbgen.ListMessagesWithUnkeyedReactionsParams{
				SpaceID: spaceID, Since: s.activitySince(), After: after, MaxRows: reactionKeysBatch,
			})
			if err != nil {
				return fmt.Errorf("list messages with reactions without a key or an author: %w", err)
			}
			if len(listed) == 0 {
				return nil
			}
			// What the statements after the lock read is what whoever held a message before left behind.
			batch, err = scope.Queries.LockMessagesForReactionKeys(ctx, dbgen.LockMessagesForReactionKeysParams{SpaceID: spaceID, Ids: listed})
			if err != nil {
				return fmt.Errorf("lock messages: %w", err)
			}
			if len(batch) == 0 {
				return nil
			}
			if err := mergeReactions(ctx, scope.Queries, spaceID, batch); err != nil {
				return err
			}
			if _, err := scope.Queries.AttributeReactions(ctx, dbgen.AttributeReactionsParams{SpaceID: spaceID, MessageIds: batch}); err != nil {
				return fmt.Errorf("write authors of messages into reactions: %w", err)
			}
			return nil
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return written, nil
		}
		if err != nil {
			return written, err
		}
		written += len(batch)
		if len(listed) < reactionKeysBatch {
			break
		}
		after = listed[len(listed)-1]
	}
	return written, nil
}

// ReactionKeysArgs gives a key to the reactions that carry none, and the author of their message to those of the last
// 30 days that lack it: those from before the columns existed, and what a pod of the release before stores while a
// rollout runs (docs/specification.md 3.9, 3.14, 5.9). The job
// is periodic and carries nothing. The release that makes the key required stops scheduling it and keeps this
// worker for the jobs a worker of this release still queues during that rollout (docs/specification.md 5.6).
type ReactionKeysArgs struct{}

func (ReactionKeysArgs) Kind() string { return "reaction_keys" }

func (ReactionKeysArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type ReactionKeysWorker struct {
	river.WorkerDefaults[ReactionKeysArgs]
	service *Service
}

func NewReactionKeysWorker(service *Service) *ReactionKeysWorker {
	return &ReactionKeysWorker{service: service}
}

func (w *ReactionKeysWorker) Timeout(*river.Job[ReactionKeysArgs]) time.Duration {
	return reactionKeysTimeout
}

func (w *ReactionKeysWorker) Work(ctx context.Context, _ *river.Job[ReactionKeysArgs]) error {
	s := w.service
	var due []uuid.UUID
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		due, err = queries.SpacesWithUnkeyedReactions(ctx, reactionKeysSpaces)
		return err
	})
	if err != nil {
		return fmt.Errorf("list spaces with reactions without a key or an author: %w", err)
	}
	var failed []error
	messages := 0
	for _, spaceID := range due {
		// What one run does not reach is still without them at the next.
		written, err := s.keyReactions(ctx, spaceID, reactionKeysRounds)
		messages += written
		if err != nil {
			failed = append(failed, fmt.Errorf("write keys of reactions in space %s: %w", spaceID, err))
		}
		if ctx.Err() != nil {
			break
		}
	}
	if messages > 0 {
		slog.InfoContext(ctx, "reactions given their key and author", "spaces", len(due)-len(failed), "messages", messages)
	}
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}
