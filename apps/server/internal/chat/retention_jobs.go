package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// RetentionInterval is how often worker looks for messages whose period is over.
	RetentionInterval = time.Hour
	// retentionPage is how many spaces or conversations one statement of the jobs takes.
	retentionPage = 500
	// retentionTimeout is what a run may take at most: a turn (PurgeTurn) and the batch it ends with.
	retentionTimeout = 2 * time.Minute
	// retentionStatement is what one statement of a batch may take. A batch takes a fraction of a second, but one the
	// limit of the role breaks off would never get done.
	retentionStatement = time.Minute
	// retentionPause bounds how long a run leaves a conversation alone between two batches. It waits as long as the
	// batch took: whoever wants to send meanwhile gets the lock of the conversation, however much is due.
	retentionPause = time.Second
)

// RetentionArgs queues the retention of every space in which a message is due (docs/specification.md 3.35), each as a
// job of its own (SpaceRetentionArgs). The job is periodic and carries nothing: what is due stands in the database.
type RetentionArgs struct{}

func (RetentionArgs) Kind() string { return "retention" }

func (RetentionArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type RetentionWorker struct {
	river.WorkerDefaults[RetentionArgs]
	service *Service
	page    int32
}

func NewRetentionWorker(service *Service) *RetentionWorker {
	return &RetentionWorker{service: service, page: retentionPage}
}

// WithPageSize makes the worker queue that many spaces per statement; for tests of what lies behind the first page.
func (w *RetentionWorker) WithPageSize(size int32) *RetentionWorker {
	w.page = size
	return w
}

func (w *RetentionWorker) Timeout(*river.Job[RetentionArgs]) time.Duration {
	return retentionTimeout
}

func (w *RetentionWorker) Work(ctx context.Context, _ *river.Job[RetentionArgs]) error {
	after := uuid.Nil
	for {
		var due []uuid.UUID
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := w.service.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
			var err error
			due, err = queries.SpacesWithExpiredMessages(ctx, dbgen.SpacesWithExpiredMessagesParams{AfterID: after, MaxRows: w.page})
			if err != nil {
				return fmt.Errorf("list spaces with messages due: %w", err)
			}
			if len(due) == 0 {
				return nil
			}
			// In the order of their ID: queueing locks the job a space has already.
			runs := make([]river.InsertManyParams, len(due))
			for i, spaceID := range due {
				runs[i] = river.InsertManyParams{Args: SpaceRetentionArgs{SpaceID: spaceID}}
			}
			if _, err := w.service.jobs.InsertManyTx(ctx, tx, runs); err != nil {
				return fmt.Errorf("queue retention of spaces: %w", err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		if len(due) < int(w.page) {
			return nil
		}
		after = due[len(due)-1]
	}
}

// SpaceRetentionArgs deletes the messages of one space whose period is over.
type SpaceRetentionArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
}

func (SpaceRetentionArgs) Kind() string { return "space_retention" }

// InsertOpts gives a space at most one such job that has not ended, so the periodic job may queue every space with
// something due.
func (SpaceRetentionArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: queue.Maintenance,
		UniqueOpts: river.UniqueOpts{
			ByArgs: true,
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		},
	}
}

// SpaceRetentionWorker deletes in batches, conversation by conversation, each batch in a transaction of its own under
// the lock of the conversation. It keeps no note of how far it came: a run that is interrupted, or whose turn is over,
// has deleted what it has deleted, and the next one starts with what is left.
type SpaceRetentionWorker struct {
	river.WorkerDefaults[SpaceRetentionArgs]
	service *Service
	batch   int32
	turn    time.Duration
	deleted prometheus.Counter
}

func NewSpaceRetentionWorker(service *Service) *SpaceRetentionWorker {
	return &SpaceRetentionWorker{
		service: service, batch: PurgeBatch, turn: PurgeTurn,
		deleted: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "nacho_retention_messages_deleted_total",
			Help: "Messages deleted because the period of their Space or channel was over.",
		}),
	}
}

// WithBatches makes the worker delete that many messages per transaction and go on for that long; for tests of what
// happens between two batches.
func (w *SpaceRetentionWorker) WithBatches(size int32, turn time.Duration) *SpaceRetentionWorker {
	w.batch, w.turn = size, turn
	return w
}

// Describe and Collect hand out what the worker counts (prometheus.Collector).
func (w *SpaceRetentionWorker) Describe(ch chan<- *prometheus.Desc) { w.deleted.Describe(ch) }

func (w *SpaceRetentionWorker) Collect(ch chan<- prometheus.Metric) { w.deleted.Collect(ch) }

func (w *SpaceRetentionWorker) Timeout(*river.Job[SpaceRetentionArgs]) time.Duration {
	return retentionTimeout
}

// NextRetry waits longer after every failure, as the queue does by itself, but never longer than until the next look at
// what is due: the job counts as there meanwhile, and nobody queues another.
func (w *SpaceRetentionWorker) NextRetry(job *river.Job[SpaceRetentionArgs]) time.Time {
	wait := time.Duration(math.Pow(float64(job.Attempt), 4)) * time.Second
	return w.service.now().Add(min(wait, RetentionInterval))
}

func (w *SpaceRetentionWorker) Work(ctx context.Context, job *river.Job[SpaceRetentionArgs]) error {
	spaceID := job.Args.SpaceID
	end := time.Now().Add(w.turn)
	var failed []error
	after := uuid.Nil
	for {
		var due []uuid.UUID
		err := w.service.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			var err error
			due, err = scope.Queries.ListConversationsWithExpiredMessages(ctx, dbgen.ListConversationsWithExpiredMessagesParams{
				SpaceID: spaceID, AfterID: after, MaxRows: retentionPage,
			})
			return err
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return nil
		}
		if err != nil {
			return errors.Join(append(failed, fmt.Errorf("list conversations with messages due: %w", err))...)
		}
		for _, conversationID := range due {
			done, err := w.expire(ctx, spaceID, conversationID, end)
			if errors.Is(err, tenant.ErrSpaceGone) {
				return nil
			}
			if err != nil {
				// One that fails does not hold up the others; the next attempt comes back to it.
				failed = append(failed, fmt.Errorf("delete messages of conversation %s: %w", conversationID, err))
				if ctx.Err() != nil {
					return errors.Join(failed...)
				}
			}
			if !done && err == nil || !time.Now().Before(end) {
				if len(failed) > 0 {
					return errors.Join(failed...)
				}
				// The rest comes behind the other jobs of the queue.
				return river.JobSnooze(0)
			}
		}
		if len(due) < retentionPage {
			return errors.Join(failed...)
		}
		after = due[len(due)-1]
	}
}

// expire deletes what is due in one conversation, batch after batch, and reports whether nothing is left before end.
func (w *SpaceRetentionWorker) expire(ctx context.Context, spaceID, conversationID uuid.UUID, end time.Time) (bool, error) {
	from := expiryPosition{}
	total := 0
	for {
		begun := time.Now()
		result, err := w.service.expireBatch(ctx, spaceID, conversationID, from, w.batch, end)
		if err != nil {
			return false, err
		}
		w.deleted.Add(float64(result.deleted))
		total += result.deleted
		if !result.more || !time.Now().Before(end) {
			if total > 0 {
				slog.InfoContext(ctx, "messages deleted by retention", "spaceId", spaceID, "conversationId", conversationID, "count", total, "done", !result.more)
			}
			return !result.more, nil
		}
		from = result.next
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(min(time.Since(begun), retentionPause)):
		}
	}
}

// expiryPosition is the message a run deleted last: what is gone stays in the index for a while, and each batch would
// otherwise pass over all of it again.
type expiryPosition struct {
	saidAt time.Time
	id     uuid.UUID
	// untold: the batches so far have deleted something, and the clients have not heard of it. The last batch tells them,
	// also one that finds nothing left.
	untold bool
}

type expiredBatch struct {
	deleted int
	more    bool
	next    expiryPosition
}

// expireBatch deletes the next messages of a conversation whose period is over, for good and without a trace: with each
// goes what hangs on it. Only a message whose thread goes on, or in whose thread somebody has scheduled a reply, stays
// as a placeholder, like one that was deleted by hand; it goes once nothing needs it any more. Neither the bots of the
// space nor the other space of a shared conversation hear of a single message (docs/specification.md 3.35). Open clients
// get one event, with the last batch or with the last one before end.
func (s *Service) expireBatch(ctx context.Context, spaceID, conversationID uuid.UUID, from expiryPosition, size int32, end time.Time) (expiredBatch, error) {
	var result expiredBatch
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		result = expiredBatch{next: from}
		if err := db.AllowLonger(ctx, scope.Tx, retentionStatement); err != nil {
			return err
		}
		// Whoever changes the period of the space holds the space, and whoever sends, replies, edits, deletes or changes
		// the period of the channel the conversation: what is found below stays as it is.
		if _, err := scope.Queries.HoldSpace(ctx, spaceID); err != nil {
			return fmt.Errorf("hold space: %w", err)
		}
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: conversationID})
		if isNoRows(err) {
			// Deleted meanwhile: another job removes it.
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock conversation: %w", err)
		}
		batch, err := readExpired(ctx, scope, conversationID, from, size)
		if err != nil {
			return err
		}
		if batch.empty() && !from.untold {
			return nil
		}
		if err := s.removeExpired(ctx, scope, batch); err != nil {
			return err
		}
		result.deleted, result.more = len(batch.due), batch.more
		if len(batch.due) > 0 {
			last := batch.due[len(batch.due)-1]
			result.next = expiryPosition{saidAt: last.CreatedAt, id: last.ID}
		}
		result.next.untold = true
		seq := conversation.ExpiredSeq
		until := conversation.ExpiredBefore
		if batch.until != nil {
			noted, err := scope.Queries.NoteExpiry(ctx, dbgen.NoteExpiryParams{SpaceID: spaceID, ID: conversationID, SaidUntil: *batch.until})
			if err != nil {
				return fmt.Errorf("note how far retention came: %w", err)
			}
			seq, until = noted.ExpiredSeq, noted.ExpiredBefore
		}
		if until == nil || (batch.more && time.Now().Before(end)) {
			return nil
		}
		pins, err := scope.Queries.CountPins(ctx, dbgen.CountPinsParams{SpaceID: spaceID, ConversationID: conversationID})
		if err != nil {
			return fmt.Errorf("count pins: %w", err)
		}
		scope.Emit(events.ToConversation(spaceID, conversationID), openapi.MessagesExpiredEvent{
			Type: openapi.MessagesExpired, SpaceId: spaceID, ConversationId: conversationID, Seq: seq, SaidUntil: *until, PinCount: int(pins),
		})
		return nil
	})
	return result, err
}

// expiredMessages is what one batch deletes.
type expiredMessages struct {
	// due are the messages whose period is over; replies and roots are their IDs, apart.
	due            []dbgen.ListExpiredMessagesRow
	replies, roots []uuid.UUID
	// threads are the messages the replies belong to, with how many of theirs go.
	threads map[uuid.UUID]int32
	// idle are placeholders of earlier runs that nothing needs any more.
	idle []uuid.UUID
	more bool
	// until is up to when everything goes with this batch, nil without a period.
	until *time.Time
}

func (b *expiredMessages) empty() bool {
	return len(b.due) == 0 && len(b.idle) == 0
}

func (b *expiredMessages) ids() []uuid.UUID {
	return append(slices.Clone(b.replies), b.roots...)
}

func readExpired(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, from expiryPosition, size int32) (*expiredMessages, error) {
	spaceID := scope.Space.ID
	batch := &expiredMessages{threads: map[uuid.UUID]int32{}}
	until, err := scope.Queries.GetConversationCutoff(ctx, dbgen.GetConversationCutoffParams{SpaceID: spaceID, ConversationID: conversationID})
	switch {
	case err == nil:
		batch.until = &until
	case !isNoRows(err):
		return nil, fmt.Errorf("work out what is due: %w", err)
	}
	if batch.until != nil {
		batch.due, err = scope.Queries.ListExpiredMessages(ctx, dbgen.ListExpiredMessagesParams{
			SpaceID: spaceID, ConversationID: conversationID, SaidUntil: until, AfterAt: from.saidAt, AfterID: from.id, MaxRows: size + 1,
		})
		if err != nil {
			return nil, fmt.Errorf("list messages due: %w", err)
		}
	}
	if len(batch.due) > int(size) {
		batch.due, batch.more = batch.due[:size], true
		// Another message of the same moment may be left.
		reached := batch.due[size-1].CreatedAt.Add(-time.Microsecond)
		batch.until = &reached
	}
	for _, message := range batch.due {
		if message.ThreadRootID == nil {
			batch.roots = append(batch.roots, message.ID)
			continue
		}
		batch.replies = append(batch.replies, message.ID)
		batch.threads[*message.ThreadRootID]++
	}
	batch.idle, err = scope.Queries.ListIdlePlaceholders(ctx, dbgen.ListIdlePlaceholdersParams{SpaceID: spaceID, ConversationID: conversationID, MaxRows: size})
	if err != nil {
		return nil, fmt.Errorf("list placeholders nothing needs: %w", err)
	}
	batch.more = batch.more || len(batch.idle) == int(size)
	return batch, nil
}

// removeExpired deletes a batch, in the order in which every transaction locks (AGENTS.md). What members change on their
// own, such as what they saved or have read, is locked in the order of its key and goes before the messages: what
// PostgreSQL takes along with a message, it locks in none.
func (s *Service) removeExpired(ctx context.Context, scope *tenant.Scope, batch *expiredMessages) error {
	if batch.empty() {
		return nil
	}
	spaceID, ids := scope.Space.ID, batch.ids()
	threads := slices.SortedFunc(maps.Keys(batch.threads), compareIDs)
	held := slices.Concat(ids, batch.idle, threads)
	if err := scope.Queries.DeleteCallsOfMessages(ctx, dbgen.DeleteCallsOfMessagesParams{SpaceID: spaceID, MessageIds: batch.roots}); err != nil {
		return fmt.Errorf("remove records of calls: %w", err)
	}
	if err := scope.Queries.LockMessagesToPurge(ctx, dbgen.LockMessagesToPurgeParams{SpaceID: spaceID, Ids: held}); err != nil {
		return fmt.Errorf("lock messages: %w", err)
	}
	// What a thread begins with goes unless it goes on without the replies of this batch.
	over, err := scope.Queries.ListThreadsOver(ctx, dbgen.ListThreadsOverParams{
		SpaceID: spaceID, Ids: slices.Concat(batch.roots, batch.idle, threads), Due: batch.roots, Replies: batch.replies,
	})
	if err != nil {
		return fmt.Errorf("look for threads that go on: %w", err)
	}
	ended := func(id uuid.UUID) bool { return slices.Contains(over, id) }
	staying, threads := slices.DeleteFunc(slices.Clone(batch.roots), ended), slices.DeleteFunc(threads, ended)
	// What has to be told somebody, before the messages take it along: who carries a copy, and who waits for a button.
	copied, err := scope.Queries.ListForwardedAmong(ctx, dbgen.ListForwardedAmongParams{SpaceID: spaceID, Ids: ids})
	if err != nil {
		return fmt.Errorf("look for copies of messages: %w", err)
	}
	buttons, err := scope.Queries.DeleteActionsOfMessages(ctx, dbgen.DeleteActionsOfMessagesParams{SpaceID: spaceID, MessageIds: ids})
	if err != nil {
		return fmt.Errorf("remove buttons of messages: %w", err)
	}
	// The pictures of previews and files outlive their messages for a while, as they do when somebody deletes one.
	// Never nil: an empty array must not be null.
	nothing := dbgen.RemovePreviewsExceptParams{SpaceID: spaceID, MessageIds: ids, KeptIds: []uuid.UUID{}, KeptUrls: []string{}}
	if err := scope.Queries.RemovePreviewsExcept(ctx, nothing); err != nil {
		return fmt.Errorf("remove previews of messages: %w", err)
	}
	if err := scope.Queries.MarkFilesOfMessagesDeleted(ctx, dbgen.MarkFilesOfMessagesDeletedParams{SpaceID: spaceID, MessageIds: ids}); err != nil {
		return fmt.Errorf("delete files of messages: %w", err)
	}
	if err := scope.Queries.DeleteSubscriptionsOfThreads(ctx, dbgen.DeleteSubscriptionsOfThreadsParams{SpaceID: spaceID, RootIds: over}); err != nil {
		return fmt.Errorf("remove followers of threads: %w", err)
	}
	saved, err := scope.Queries.DeleteSavedOfMessages(ctx, dbgen.DeleteSavedOfMessagesParams{SpaceID: spaceID, MessageIds: ids})
	if err != nil {
		return fmt.Errorf("remove saved entries: %w", err)
	}
	if err := scope.Queries.DeleteNotificationsOfMessages(ctx, dbgen.DeleteNotificationsOfMessagesParams{SpaceID: spaceID, MessageIds: ids}); err != nil {
		return fmt.Errorf("remove notifications of messages: %w", err)
	}
	if err := dropDraftsOfThreads(ctx, scope, over); err != nil {
		return err
	}
	if going := slices.Concat(batch.replies, over); len(going) > 0 {
		gone, err := scope.Queries.PurgeMessages(ctx, dbgen.PurgeMessagesParams{SpaceID: spaceID, Ids: going})
		if err != nil {
			return fmt.Errorf("remove messages: %w", err)
		}
		if gone != int64(len(going)) {
			// The policy of the table lets only messages go that are due. One that stays must not lose what hangs on it.
			return fmt.Errorf("removed %d of %d messages", gone, len(going))
		}
	}
	if len(staying) > 0 {
		if err := scope.Queries.ExpireMessages(ctx, dbgen.ExpireMessagesParams{SpaceID: spaceID, Ids: staying}); err != nil {
			return fmt.Errorf("take out the text of messages: %w", err)
		}
		if err := scope.Queries.ClearExpiredMessages(ctx, dbgen.ClearExpiredMessagesParams{SpaceID: spaceID, Ids: staying}); err != nil {
			return fmt.Errorf("clear what hung on messages: %w", err)
		}
	}
	if err := queueForIndex(ctx, scope, s.jobs, ids); err != nil {
		return err
	}
	if len(threads) > 0 {
		removed := make([]int32, len(threads))
		for i, id := range threads {
			removed[i] = batch.threads[id]
		}
		if err := scope.Queries.SettleThreads(ctx, dbgen.SettleThreadsParams{SpaceID: spaceID, RootIds: threads, Removed: removed}); err != nil {
			return fmt.Errorf("count replies that are left: %w", err)
		}
	}
	return s.expiredGone(ctx, scope, copied, buttons, saved)
}

// expiredGone tells whoever had something from messages that are gone: jobs clear the copies in messages that forward
// one of them, whatever waited for a button hears that no choice will come, and whoever saved one that the entry is
// gone.
func (s *Service) expiredGone(ctx context.Context, scope *tenant.Scope, copied []uuid.UUID, buttons []dbgen.DeleteActionsOfMessagesRow, saved []dbgen.SavedMessage) error {
	spaceID := scope.Space.ID
	if len(copied) > 0 {
		clearing := make([]river.InsertManyParams, len(copied))
		for i, id := range copied {
			// Nobody waits for these: they leave the queue of the copies to a deletion by hand.
			clearing[i] = river.InsertManyParams{
				Args: ForwardsClearArgs{SpaceID: spaceID, MessageID: &id}, InsertOpts: &river.InsertOpts{Queue: queue.Maintenance},
			}
		}
		if _, err := s.jobs.InsertManyTx(ctx, scope.Tx, clearing); err != nil {
			return fmt.Errorf("queue clearing of copies: %w", err)
		}
	}
	for _, button := range buttons {
		if err := s.dropJob(ctx, scope, button.JobID); err != nil {
			return err
		}
		if button.State != actionsOpen {
			continue
		}
		if err := s.settled(ctx, scope, ActionsSettledArgs{SpaceID: spaceID, MessageID: button.MessageID, Outcome: OutcomeDeleted}); err != nil {
			return err
		}
	}
	return s.savedGone(ctx, scope.Tx, scope.Outbox, spaceID, saved)
}
