package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The index of the search engine (docs/specification.md 5.11). PostgreSQL stays the source: whatever changes the text of
// a message queues a job in its transaction, and the job writes what PostgreSQL says by then. A second job looks after
// the index as a whole: it makes one, writes what was there before, and does so again whenever the index is lost, is
// that of an earlier release, or does not match the database any more.

const (
	// QueueSearch is the queue of what is written to the search engine: an engine that does not answer holds up nothing
	// else.
	QueueSearch = "search"
	// writePriority lets the job that looks after the index pass those that write messages, however many wait.
	writePriority = 2
	// writeBatch is how many messages one job writes at most, and one request of the job that writes them all.
	writeBatch = 500
	// writeTimeout is what writing a batch may take.
	writeTimeout = 45 * time.Second
	// engineWait is how long a job waits in its place for an engine that does not answer, and engineSnooze how long it
	// then stands aside. The jobs behind it stay untouched meanwhile, however long that takes.
	engineWait   = 15 * time.Second
	engineSnooze = 10 * time.Second
	// newerSnooze is how long a job stands aside for a pod of a newer release, whose index it cannot write.
	newerSnooze = time.Minute

	// SearchEngineInterval is how often worker looks after the index.
	SearchEngineInterval = time.Minute
	// buildTurn is how long a run writes what was there before; the next goes on where it ended.
	buildTurn = 75 * time.Second
	// buildTimeout is what a run may take: a turn, the batch it ends with, and what follows the last one.
	buildTimeout = 2 * time.Minute
	// buildWriters is how many batches it writes at once.
	buildWriters = 4
	// transactionsWait is how long a run waits for the transactions that may have changed a message without knowing of
	// the index.
	transactionsWait = 30 * time.Second
	// unattended is how long nobody may have looked after an index that goes on being used. In a longer time a release
	// without a search engine may have run, whose messages the index would lack for good; an index of a newer release is
	// left to its pods for as long.
	unattended = 15 * time.Minute
	// expungeEvery is after how many looks the removed documents leave the disk as well: about every hour.
	expungeEvery = 60
)

// UseSearchEngine makes the service search with this engine as well, and its jobs write the index of it.
func (s *Service) UseSearchEngine(engine *searchengine.Engine) {
	s.engine = engine
}

// queueForIndex queues the writing of messages to the index of the search engine, if there is one: whether they were
// stored, changed or deleted. It runs in the transaction of that change, after it.
func queueForIndex(ctx context.Context, scope *tenant.Scope, jobs Inserter, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	kept, err := scope.Queries.SearchIndexKept(ctx)
	if err != nil {
		return fmt.Errorf("look for a search engine: %w", err)
	}
	if !kept {
		return nil
	}
	for batch := range slices.Chunk(ids, writeBatch) {
		if _, err := jobs.InsertTx(ctx, scope.Tx, SearchWriteArgs{SpaceID: scope.Space.ID, MessageIDs: batch}, nil); err != nil {
			return fmt.Errorf("queue messages for the search engine: %w", err)
		}
	}
	return nil
}

// SearchWriteArgs brings messages into the index of the search engine as they are when the job runs, and takes out those
// that are gone.
type SearchWriteArgs struct {
	SpaceID    uuid.UUID   `json:"spaceId"`
	MessageIDs []uuid.UUID `json:"messageIds"`
}

func (SearchWriteArgs) Kind() string { return "search_write" }

func (SearchWriteArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueSearch, Priority: writePriority}
}

type SearchWriteWorker struct {
	river.WorkerDefaults[SearchWriteArgs]
	service *Service
}

func NewSearchWriteWorker(service *Service) *SearchWriteWorker {
	return &SearchWriteWorker{service: service}
}

func (w *SearchWriteWorker) Timeout(*river.Job[SearchWriteArgs]) time.Duration { return writeTimeout }

// Work writes the messages. Two jobs may write the same one in any order: each reads what PostgreSQL has, and the index
// keeps the later revision.
func (w *SearchWriteWorker) Work(ctx context.Context, job *river.Job[SearchWriteArgs]) error {
	s := w.service
	if s.engine == nil {
		return s.leaveIndex(ctx)
	}
	if !s.engine.Await(ctx, engineWait) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return river.JobSnooze(engineSnooze)
	}
	args := job.Args
	index, documents, err := s.documents(ctx, args.SpaceID, args.MessageIDs)
	if err != nil {
		return err
	}
	switch {
	case index.IndexName == nil || index.Layout < searchengine.Layout:
		// Nobody keeps an index, or a new one follows. What this job is about was committed before, so whoever begins the
		// next one finds it.
		return nil
	case index.Layout > searchengine.Layout:
		return river.JobSnooze(newerSnooze)
	}
	gone := slices.Clone(args.MessageIDs)
	for _, document := range documents {
		gone = slices.DeleteFunc(gone, func(id uuid.UUID) bool { return id == document.ID })
	}
	err = s.engine.Write(ctx, *index.IndexName, documents, args.SpaceID, gone)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, searchengine.ErrNoIndex):
		// It is built anew, from what PostgreSQL has by then.
		return nil
	case errors.Is(ctx.Err(), context.Canceled):
		return err
	default:
		// The engine has said so in the log, or it takes longer than the job may. A failure would only give the job up one
		// day, and the message with it.
		return river.JobSnooze(engineSnooze)
	}
}

// documents reads messages of a space for the index, as they are now, and which index there is. A message that is
// deleted, or whose space is gone, is not among them.
func (s *Service) documents(ctx context.Context, spaceID uuid.UUID, ids []uuid.UUID) (dbgen.SearchEngine, []searchengine.Document, error) {
	var index dbgen.SearchEngine
	var documents []searchengine.Document
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		documents = nil
		var err error
		if index, err = scope.Queries.GetSearchEngine(ctx); err != nil {
			return fmt.Errorf("read what is known of the search engine: %w", err)
		}
		rows, err := scope.Queries.ListSearchDocuments(ctx, dbgen.ListSearchDocumentsParams{SpaceID: spaceID, Ids: ids})
		if err != nil {
			return fmt.Errorf("read messages for the search engine: %w", err)
		}
		for _, row := range rows {
			documents = append(documents, searchengine.Document{
				ID: row.ID, Space: spaceID, Conversation: row.ConversationID, Author: row.AuthorID, At: row.CreatedAt,
				Revision: row.Revision, HasFile: row.HasFile, HasLink: row.HasLink, InThread: row.InThread,
				Own:       searchengine.Text{Written: row.Own, German: wordsOf(row.OwnDe), English: wordsOf(row.OwnEn)},
				Forwarded: searchengine.Text{Written: row.Forwarded, German: wordsOf(row.ForwardedDe), English: wordsOf(row.ForwardedEn)},
			})
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		index, err = s.searchIndex(ctx)
		return index, nil, err
	}
	return index, documents, err
}

// wordsOf returns the words of a text in the order of their places. PostgreSQL gives them in that of the alphabet.
func wordsOf(vector pgtype.TSVector) []searchengine.Word {
	var words []searchengine.Word
	for _, lexeme := range vector.Lexemes {
		for _, place := range lexeme.Positions {
			words = append(words, searchengine.Word{Text: lexeme.Word, Place: int(place.Position)})
		}
	}
	slices.SortStableFunc(words, func(a, b searchengine.Word) int { return a.Place - b.Place })
	return words
}

// searchIndex is what PostgreSQL knows of the index.
func (s *Service) searchIndex(ctx context.Context) (dbgen.SearchEngine, error) {
	var index dbgen.SearchEngine
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		index, err = queries.GetSearchEngine(ctx)
		return err
	})
	if err != nil {
		return index, fmt.Errorf("read what is known of the search engine: %w", err)
	}
	return index, nil
}

// leaveIndex notes that nobody writes an index any more: the installation has given up its search engine. Should it get
// one again, a new index is built.
func (s *Service) leaveIndex(ctx context.Context) error {
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		left, err := queries.LeaveSearchIndex(ctx)
		if err == nil && left > 0 {
			slog.InfoContext(ctx, "the installation has no search engine any more, its index is not written further")
		}
		return err
	})
	if err != nil {
		return fmt.Errorf("leave the index of the search engine: %w", err)
	}
	return nil
}

// SearchEngineArgs looks after the index of the search engine. The job is periodic and carries nothing.
type SearchEngineArgs struct{}

func (SearchEngineArgs) Kind() string { return "search_engine" }

// InsertOpts gives the installation at most one that has not ended: building an index takes many runs, one after the
// other.
func (SearchEngineArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: QueueSearch,
		UniqueOpts: river.UniqueOpts{
			ByState: []rivertype.JobState{
				rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning,
				rivertype.JobStateRetryable, rivertype.JobStateScheduled,
			},
		},
	}
}

type SearchEngineWorker struct {
	river.WorkerDefaults[SearchEngineArgs]
	service *Service
}

func NewSearchEngineWorker(service *Service) *SearchEngineWorker {
	return &SearchEngineWorker{service: service}
}

func (w *SearchEngineWorker) Timeout(*river.Job[SearchEngineArgs]) time.Duration { return buildTimeout }

// NextRetry is the next look: a failure is no reason to look less often.
func (w *SearchEngineWorker) NextRetry(*river.Job[SearchEngineArgs]) time.Time {
	return w.service.now().Add(SearchEngineInterval)
}

// Work makes sure that there is an index with every message, and goes on with one that is being written.
func (w *SearchEngineWorker) Work(ctx context.Context, _ *river.Job[SearchEngineArgs]) error {
	s := w.service
	if s.engine == nil {
		return s.leaveIndex(ctx)
	}
	known, err := s.searchIndex(ctx)
	if err != nil {
		return err
	}
	now := s.now()
	attended := now.Sub(known.LookedAt) < unattended
	if now.Before(known.Earliest) || (known.IndexName != nil && known.Layout > searchengine.Layout && attended) {
		return nil
	}
	if !s.engine.Await(ctx, engineWait) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !attended {
			return nil // it is built anew once the engine is there
		}
		// Nothing gets lost meanwhile: what changes waits as a job.
		return s.aboutIndex(ctx, "note a look at the search engine", func(queries *dbgen.Queries) error {
			return queries.AttendSearchEngine(ctx)
		})
	}
	index, found, err := s.usableIndex(ctx, known, attended)
	if err != nil {
		return err
	}
	switch {
	case index == "":
		if index, err = s.beginIndex(ctx); err != nil {
			return err
		}
		known.Complete, known.AfterSpace, known.AfterMessage = false, uuid.Nil, uuid.Nil
	case !found.Whole:
		// It may come back, as after a start of the engine. This is no look at it: if it stays away, it soon counts as one
		// nobody looks after, and a new one is built.
		slog.WarnContext(ctx, "a part of the index of the search engine is missing", "index", index)
		return nil
	}
	// First here, then in the index: the two differ by one at most, however often one of them is not noted.
	looks := found.Looks + 1
	err = s.aboutIndex(ctx, "count a look at the index", func(queries *dbgen.Queries) error {
		return queries.LookAtSearchIndex(ctx, dbgen.LookAtSearchIndexParams{IndexName: index, Looks: looks})
	})
	if err != nil {
		return err
	}
	if err := s.engine.Note(ctx, index, looks); err != nil {
		return err
	}
	if !known.Complete {
		done, err := s.fillIndex(ctx, index, known.AfterSpace, known.AfterMessage)
		if err != nil {
			return err
		}
		if !done {
			return river.JobSnooze(0)
		}
		return s.completeIndex(ctx, index)
	}
	if !found.Published {
		return s.completeIndex(ctx, index)
	}
	// One nobody uses only stays where something failed.
	if err := s.engine.RemoveOthers(ctx, index); err != nil {
		return err
	}
	if looks%expungeEvery == 0 {
		return s.engine.Expunge(ctx, index)
	}
	return nil
}

// aboutIndex runs fn in a transaction of its own; doing says what it is for.
func (s *Service) aboutIndex(ctx context.Context, doing string, fn func(queries *dbgen.Queries) error) error {
	if err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error { return fn(queries) }); err != nil {
		return fmt.Errorf("%s: %w", doing, err)
	}
	return nil
}

// usableIndex returns the index PostgreSQL knows, and its condition, or nothing if a new one has to be made: there is
// none, it is that of another layout or has the name of another prefix, nobody was there to write to it for a while, it
// is lost, or it does not match the database. That is so where one of the two came back from an earlier time, from a
// backup for example: they count the looks at the index together.
func (s *Service) usableIndex(ctx context.Context, known dbgen.SearchEngine, attended bool) (string, searchengine.Condition, error) {
	var found searchengine.Condition
	if known.IndexName == nil {
		return "", found, nil
	}
	index := *known.IndexName
	if known.Layout != searchengine.Layout || !attended || !s.engine.Names(index) {
		slog.InfoContext(ctx, "the index of the search engine is out of date and is built anew", "index", index, "layout", known.Layout, "lookedAt", known.LookedAt)
		return "", found, nil
	}
	found, err := s.engine.Inspect(ctx, index)
	if err != nil {
		return "", found, err
	}
	if !found.Writable || found.Looks > known.Looks || found.Looks < known.Looks-1 {
		slog.WarnContext(ctx, "the index of the search engine is lost or does not match the database and is built anew", "index", index, "found", found.Writable)
		return "", searchengine.Condition{}, nil
	}
	return index, found, nil
}

// beginIndex makes a new index and has every change written to it from now on. The ones before go first: PostgreSQL
// answers until the new one is complete, and the volume does not have to hold two.
func (s *Service) beginIndex(ctx context.Context) (string, error) {
	err := s.aboutIndex(ctx, "note that there is no index", func(queries *dbgen.Queries) error {
		return queries.LoseSearchIndex(ctx)
	})
	if err != nil {
		return "", err
	}
	if err := s.engine.RemoveOthers(ctx, ""); err != nil {
		return "", err
	}
	index, err := s.engine.Create(ctx)
	if err != nil {
		return "", err
	}
	err = s.aboutIndex(ctx, "begin an index", func(queries *dbgen.Queries) error {
		return queries.BeginSearchIndex(ctx, dbgen.BeginSearchIndexParams{IndexName: index, Layout: searchengine.Layout})
	})
	if err != nil {
		return "", err
	}
	slog.InfoContext(ctx, "index of the search engine begun", "index", index)
	return index, nil
}

// fillIndex writes the messages that were there before the index, from this one of this space on, until its turn is
// over, and reports whether it reached the end. A message that changes meanwhile has a job of its own, and the index
// keeps the later of the two.
func (s *Service) fillIndex(ctx context.Context, index string, space, after uuid.UUID) (bool, error) {
	end := s.now().Add(buildTurn)
	if space == uuid.Nil {
		if waited, err := s.awaitTransactions(ctx); err != nil || !waited {
			return false, err
		}
	}
	for {
		if space != uuid.Nil {
			done, err := s.fillSpace(ctx, index, space, after, end)
			if err != nil || !done {
				return false, err
			}
		}
		var next []uuid.UUID
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := s.aboutIndex(ctx, "find the next space for the search engine", func(queries *dbgen.Queries) error {
			var err error
			next, err = queries.SpacesAfter(ctx, dbgen.SpacesAfterParams{After: space, MaxRows: 1})
			return err
		})
		if err != nil {
			return false, err
		}
		if len(next) == 0 {
			return true, nil
		}
		space, after = next[0], uuid.Nil
	}
}

// awaitTransactions waits for every transaction that has changed something before now: one that changed a message may not
// have seen that there is an index, and its message only stands in the database once it has ended. It reports whether
// they all have.
func (s *Service) awaitTransactions(ctx context.Context) (bool, error) {
	end := s.now().Add(transactionsWait)
	var now int64
	for {
		var running dbgen.TransactionsUnderWayRow
		err := s.aboutIndex(ctx, "look for transactions under way", func(queries *dbgen.Queries) error {
			var err error
			running, err = queries.TransactionsUnderWay(ctx)
			return err
		})
		if err != nil {
			return false, err
		}
		if now == 0 {
			now = running.This
		}
		if running.Oldest >= now {
			return true, nil
		}
		if !s.now().Before(end) {
			// Those of other databases on the same server count as well.
			slog.WarnContext(ctx, "the index of the search engine waits for a transaction that has been open in PostgreSQL for long", "waited", transactionsWait.String())
			return false, nil
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
}

// fillSpace writes the messages of a space behind one of them, and reports whether it reached the last.
func (s *Service) fillSpace(ctx context.Context, index string, space, after uuid.UUID, end time.Time) (bool, error) {
	for {
		var ids []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, space, func(scope *tenant.Scope) error {
			var err error
			ids, err = scope.Queries.ListMessagesToIndex(ctx, dbgen.ListMessagesToIndexParams{
				SpaceID: space, After: after, MaxRows: buildWriters * writeBatch,
			})
			return err
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return true, nil
		}
		if err != nil {
			return false, fmt.Errorf("list messages for the search engine: %w", err)
		}
		if len(ids) == 0 {
			return true, nil
		}
		writers, writing := errgroup.WithContext(ctx)
		for batch := range slices.Chunk(ids, writeBatch) {
			writers.Go(func() error {
				_, documents, err := s.documents(writing, space, batch)
				if err != nil {
					return err
				}
				return s.engine.Write(writing, index, documents, space, nil)
			})
		}
		if err := writers.Wait(); err != nil {
			return false, err
		}
		after = ids[len(ids)-1]
		err = s.aboutIndex(ctx, "note how far the index is", func(queries *dbgen.Queries) error {
			return queries.NoteSearchIndexProgress(ctx, dbgen.NoteSearchIndexProgressParams{IndexName: index, AfterSpace: space, AfterMessage: after})
		})
		if err != nil {
			return false, err
		}
		if !s.now().Before(end) {
			return false, nil
		}
	}
}

// completeIndex has searches ask the index from now on.
func (s *Service) completeIndex(ctx context.Context, index string) error {
	if err := s.engine.Publish(ctx, index); err != nil {
		return err
	}
	err := s.aboutIndex(ctx, "note that the index is complete", func(queries *dbgen.Queries) error {
		return queries.CompleteSearchIndex(ctx, index)
	})
	if err != nil {
		return err
	}
	slog.InfoContext(ctx, "index of the search engine complete", "index", index)
	return nil
}

// WatchSearchEngine keeps an eye on the engine until ctx ends: whether it answers and whether its index is up to date.
// Until the first look, PostgreSQL answers and nothing is written.
func WatchSearchEngine(ctx context.Context, pool *pgxpool.Pool, engine *searchengine.Engine) {
	every := time.NewTicker(searchengine.LookInterval)
	defer every.Stop()
	for {
		LookAtSearchEngine(ctx, pool, engine)
		select {
		case <-every.C:
		case <-ctx.Done():
			return
		}
	}
}

// LookAtSearchEngine is one look of WatchSearchEngine.
func LookAtSearchEngine(ctx context.Context, pool *pgxpool.Pool, engine *searchengine.Engine) {
	var state searchengine.State
	known, err := dbgen.New(pool).GetSearchEngine(ctx)
	if err == nil && known.IndexName != nil {
		state = searchengine.State{Index: *known.IndexName, Layout: known.Layout, Complete: known.Complete}
		state.Delay, err = unwritten(ctx, pool)
	}
	if err != nil {
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "state of the search index not read", "error", err)
		}
		// Searches go to PostgreSQL, whatever becomes of them there.
		state = searchengine.State{}
	}
	engine.Look(ctx, state)
}

// unwritten is for how long the change that has waited longest has not been written to the index.
func unwritten(ctx context.Context, pool *pgxpool.Pool) (time.Duration, error) {
	jobs := pgx.Identifier{db.JobSchema, "river_job"}.Sanitize()
	var seconds float64
	// Of those that are ready the first ones are looked at, in the order in which they are taken
	// (river_job_prioritized_fetching_index); of the others there are only a few.
	err := pool.QueryRow(ctx, `
		select coalesce(extract(epoch from now() - min(created_at)), 0)::float8
		from (
		    (select created_at from `+jobs+`
		     where state = 'available' and queue = $1 and priority = $2
		     order by scheduled_at, id
		     limit 100)
		    union all
		    select created_at from `+jobs+`
		    where state in ('running', 'retryable', 'scheduled') and queue = $1 and kind = $3
		) waiting`, QueueSearch, writePriority, SearchWriteArgs{}.Kind()).Scan(&seconds)
	return time.Duration(seconds * float64(time.Second)), err
}

// SearchEngineDelay says for how many seconds the index of the search engine has been behind: for how long the change
// that has waited longest has not been written, or, while there is no complete index, for how long building it has made
// no progress. started is when the pod that asks began: an installation that has just got its search engine is behind
// from then on, not since the last one.
func SearchEngineDelay(ctx context.Context, pool *pgxpool.Pool, started time.Time) (float64, error) {
	known, err := dbgen.New(pool).GetSearchEngine(ctx)
	if err != nil {
		return 0, err
	}
	if known.IndexName == nil || !known.Complete {
		since := slices.MaxFunc([]time.Time{known.ProgressedAt, known.Earliest, started}, time.Time.Compare)
		return max(time.Since(since), 0).Seconds(), nil
	}
	delay, err := unwritten(ctx, pool)
	return delay.Seconds(), err
}
