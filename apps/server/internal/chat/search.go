package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const (
	// MaxSearchQueryLength is how long a search may be. Clients read it from x-limits of
	// openapi/openapi.yaml; a test keeps both in step.
	MaxSearchQueryLength = 200
	// maxSearchMatches is how many words of a hit are named for highlighting.
	maxSearchMatches = 20
	// markStart and markEnd frame the words of a text that matched. No message holds them: control
	// characters are refused when it is stored (validate.Text).
	markStart = "\x01"
	markEnd   = "\x02"
	// searchCandidates is how many messages the index of the words names for a page of a search, before anybody asks
	// which of them the member may read (searchPage). They fill the page of whoever reads more than a small part of
	// the space, and a word that occurs less often is answered from the index alone.
	searchCandidates = 500

	// SearchSweepInterval is how often worker looks for messages that are not in the search index yet.
	SearchSweepInterval = 15 * time.Minute
	searchIndexBatch    = 500
	// searchIndexRounds bounds how much of a space one run of a job writes; what is left follows in the
	// next.
	searchIndexRounds  = 100
	searchSweepSpaces  = 100
	searchIndexTimeout = 10 * time.Minute
)

// index writes the entries of messages in the search index anew: after one was stored, with its files,
// and after its text changed. It runs in the transaction of that change, or in one of the jobs that write
// the index of a space; it holds the messages before it calls this (IndexMessages). The language is the one
// the space has at the moment of writing: one read at the start of the transaction may have changed since
// (docs/specification.md 3.12).
func index(ctx context.Context, scope *tenant.Scope, messageIDs ...uuid.UUID) error {
	err := scope.Queries.IndexMessages(ctx, dbgen.IndexMessagesParams{SpaceID: scope.Space.ID, Ids: messageIDs})
	if err != nil {
		return fmt.Errorf("write search index: %w", err)
	}
	return nil
}

// SearchFilter narrows a search: to a conversation, to what one member wrote, to a time, to messages
// that carry a file.
type SearchFilter struct {
	ConversationID *uuid.UUID
	AuthorID       *uuid.UUID
	Since          *time.Time
	Until          *time.Time
	HasFile        bool
}

type searchCursor struct {
	ID uuid.UUID `json:"i"`
}

// matchesIn returns the words a marked text frames, each once, as they stand there.
func matchesIn(marked string) []string {
	matches := []string{}
	seen := map[string]bool{}
	for len(matches) < maxSearchMatches {
		_, rest, found := strings.Cut(marked, markStart)
		if !found {
			break
		}
		word, after, closed := strings.Cut(rest, markEnd)
		if !closed {
			break
		}
		marked = after
		if key := strings.ToLower(word); word != "" && !seen[key] {
			seen[key] = true
			matches = append(matches, word)
		}
	}
	return matches
}

// SearchQuery checks what somebody searches for and returns it the way the search takes it: one line,
// without space around it. What nobody sees, such as a soft hyphen or a mark of direction that came along
// with text copied out of a message, is left out rather than refused: messages may hold it. Control
// characters are still refused. field names the input it came from.
func SearchQuery(fields *validate.Fields, field, query string) string {
	return fields.Line(field, validate.WithoutUnseen(query), 1, MaxSearchQueryLength)
}

// searchPage finds the messages of a page of a search. The latest messages of the space with its words come from their
// index, as candidates, and a query under row-level security picks those the member finds: in such a query itself,
// PostgreSQL cannot use the index (docs/specification.md 5.11). Fewer candidates than asked for are all there are. If
// there are more and the page is not full, because the member or a filter leaves out most of them, SearchMessages goes
// on behind the last candidate: more candidates would mostly be read in vain, and it may start from the conversations.
//
// The statements run under READ COMMITTED, so each sees what was committed before it. A message that is edited between
// them and only then has the words is no candidate, and one that loses them is no hit any more: the page can miss a
// hit until the next search. Nothing is shown that the member may not read: every hit comes from a statement that checks it.
func searchPage(ctx context.Context, queries *dbgen.Queries, search dbgen.SearchMessagesParams) ([]dbgen.SearchMessagesRow, error) {
	candidates, err := queries.SearchCandidates(ctx, dbgen.SearchCandidatesParams{
		SearchLanguage: search.SearchLanguage,
		Query:          search.Query,
		BeforeID:       search.BeforeID,
		MaxRows:        searchCandidates,
	})
	if err != nil || len(candidates) == 0 {
		return nil, err
	}
	found, err := queries.SearchAmongCandidates(ctx, dbgen.SearchAmongCandidatesParams{
		SearchLanguage: search.SearchLanguage,
		Query:          search.Query,
		MarkStart:      search.MarkStart,
		MarkEnd:        search.MarkEnd,
		MemberID:       search.MemberID,
		SpaceID:        search.SpaceID,
		Candidates:     candidates,
		ConversationID: search.ConversationID,
		AuthorID:       search.AuthorID,
		Since:          search.Since,
		Until:          search.Until,
		HasFile:        search.HasFile,
		MaxRows:        search.MaxRows,
	})
	if err != nil {
		return nil, err
	}
	hits := make([]dbgen.SearchMessagesRow, 0, len(found))
	for _, hit := range found {
		hits = append(hits, dbgen.SearchMessagesRow(hit))
	}
	missing := search.MaxRows - int32(len(hits))
	if missing == 0 || len(candidates) < searchCandidates {
		return hits, nil
	}
	search.BeforeID, search.MaxRows = candidates[len(candidates)-1], missing
	rest, err := queries.SearchMessages(ctx, search)
	if err != nil {
		return nil, err
	}
	return append(hits, rest...), nil
}

// SearchMessages returns a page of the messages of a space that match a query, the latest first. It finds
// only what the acting member may read: messages of conversations they belong to.
func (s *Service) SearchMessages(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, query string, filter SearchFilter, cursor *string, limit *int) (openapi.SearchResultList, error) {
	var list openapi.SearchResultList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	fields := &validate.Fields{}
	text := SearchQuery(fields, "query", query)
	if !validate.Storable(filter.Since) {
		fields.Add("since", apierror.FieldInvalid)
	}
	if !validate.Storable(filter.Until) {
		fields.Add("until", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return list, err
	}
	// Before everything: behind any id.
	position := searchCursor{ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SearchResultList{Items: []openapi.SearchResult{}}
		// Whoever names a conversation hears what reading it would say: that it does not exist, or that
		// they do not belong to it.
		if filter.ConversationID != nil {
			if _, err := readable(ctx, scope, *filter.ConversationID); err != nil {
				return err
			}
		}
		rows, err := searchPage(ctx, scope.Queries, dbgen.SearchMessagesParams{
			SearchLanguage: scope.Space.SearchLanguage,
			Query:          text,
			MarkStart:      markStart,
			MarkEnd:        markEnd,
			MemberID:       scope.Member.ID,
			SpaceID:        spaceID,
			BeforeID:       position.ID,
			ConversationID: filter.ConversationID,
			AuthorID:       filter.AuthorID,
			Since:          filter.Since,
			Until:          filter.Until,
			HasFile:        filter.HasFile,
			MaxRows:        int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("search messages: %w", err)
		}
		rows, more := page.Next(rows, size)
		found := make([]dbgen.Message, 0, len(rows))
		for _, row := range rows {
			found = append(found, row.Message)
		}
		shown, err := s.present(ctx, scope, found)
		if err != nil {
			return err
		}
		for i, row := range rows {
			list.Items = append(list.Items, openapi.SearchResult{Message: shown[i], Matches: matchesIn(row.Marked)})
		}
		if more {
			if list.NextCursor, err = page.Encode(searchCursor{ID: found[len(found)-1].ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// SearchLanguageChanged has the search index of a space written anew: its words are stemmed in the
// language the space had when they were stored.
func (s *Service) SearchLanguageChanged(ctx context.Context, change Change) error {
	if _, err := s.jobs.InsertTx(ctx, change.Tx, SearchIndexArgs{SpaceID: change.SpaceID}, nil); err != nil {
		return fmt.Errorf("queue search index: %w", err)
	}
	return nil
}

// indexSpace writes messages of a space into the search index, in the order of their ids from after on:
// all of them, or only those that are not in it yet. Each batch is a transaction of its own and reads the
// language the space has then. It returns the last message it wrote and whether it reached the end.
//
// The batch locks its messages as it lists them (ListMessagesToIndex), in the order of their ids, without the
// lock of their conversations, and writes their rows in the index with the statement after that. That is the
// order of who edits or deletes, who holds the conversation, then the message, then its row in the index:
// whoever comes second waits, and the batch writes what is there after the wait: a deleted message not at all,
// and of a copy that was cleared (clearForwards) only the comment. Nothing here waits for a conversation, and two
// batches take the messages they share in the same order.
func (s *Service) indexSpace(ctx context.Context, spaceID, after uuid.UUID, onlyMissing bool, rounds int) (uuid.UUID, bool, error) {
	for range rounds {
		var batch []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			var err error
			batch, err = scope.Queries.ListMessagesToIndex(ctx, dbgen.ListMessagesToIndexParams{
				SpaceID: spaceID, After: after, OnlyMissing: onlyMissing, MaxRows: searchIndexBatch,
			})
			if err != nil {
				return fmt.Errorf("list messages to index: %w", err)
			}
			if len(batch) == 0 {
				return nil
			}
			if err := index(ctx, scope, batch...); err != nil {
				return err
			}
			if err := scope.Queries.MarkMessagesIndexed(ctx, dbgen.MarkMessagesIndexedParams{SpaceID: spaceID, Ids: batch}); err != nil {
				return fmt.Errorf("mark messages as indexed: %w", err)
			}
			return nil
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return after, true, nil
		}
		if err != nil {
			return after, false, err
		}
		if len(batch) > 0 {
			after = batch[len(batch)-1]
		}
		if len(batch) < searchIndexBatch {
			return after, true, nil
		}
	}
	return after, false, nil
}

// SearchIndexArgs writes the search index of a space anew, from the message after After on. api inserts
// the job in the transaction that changes the search language of the space; a run that does not reach the
// end inserts the one that goes on.
type SearchIndexArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	After   uuid.UUID `json:"after"`
}

func (SearchIndexArgs) Kind() string { return "search_index" }

type SearchIndexWorker struct {
	river.WorkerDefaults[SearchIndexArgs]
	service *Service
}

func NewSearchIndexWorker(service *Service) *SearchIndexWorker {
	return &SearchIndexWorker{service: service}
}

func (w *SearchIndexWorker) Timeout(*river.Job[SearchIndexArgs]) time.Duration {
	return searchIndexTimeout
}

func (w *SearchIndexWorker) Work(ctx context.Context, job *river.Job[SearchIndexArgs]) error {
	s := w.service
	args := job.Args
	last, done, err := s.indexSpace(ctx, args.SpaceID, args.After, false, searchIndexRounds)
	if err != nil {
		return fmt.Errorf("write search index of space: %w", err)
	}
	if done {
		slog.InfoContext(ctx, "search index of space written anew", "spaceId", args.SpaceID)
		return nil
	}
	err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		_, err := s.jobs.InsertTx(ctx, scope.Tx, SearchIndexArgs{SpaceID: args.SpaceID, After: last}, nil)
		return err
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("queue the rest of the search index: %w", err)
	}
	return nil
}

// SearchSweepArgs writes into the search index what is not in it yet: the messages from before there was
// a search, and what a pod of the release before stores while a rollout runs. The job is periodic and
// carries nothing.
type SearchSweepArgs struct{}

func (SearchSweepArgs) Kind() string { return "search_sweep" }

func (SearchSweepArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: queue.Maintenance}
}

type SearchSweepWorker struct {
	river.WorkerDefaults[SearchSweepArgs]
	service *Service
}

func NewSearchSweepWorker(service *Service) *SearchSweepWorker {
	return &SearchSweepWorker{service: service}
}

func (w *SearchSweepWorker) Timeout(*river.Job[SearchSweepArgs]) time.Duration {
	return searchIndexTimeout
}

func (w *SearchSweepWorker) Work(ctx context.Context, _ *river.Job[SearchSweepArgs]) error {
	s := w.service
	var due []uuid.UUID
	// The question runs across spaces, so the schema answers it through a function of its own.
	err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
		var err error
		due, err = queries.SpacesToIndex(ctx, searchSweepSpaces)
		return err
	})
	if err != nil {
		return fmt.Errorf("list spaces to index: %w", err)
	}
	var failed []error
	for _, spaceID := range due {
		// What one run does not reach is still missing at the next.
		if _, _, err := s.indexSpace(ctx, spaceID, uuid.Nil, true, searchIndexRounds); err != nil {
			failed = append(failed, fmt.Errorf("index messages of space %s: %w", spaceID, err))
		}
		if ctx.Err() != nil {
			break
		}
	}
	if len(due) > 0 {
		slog.InfoContext(ctx, "messages written into the search index", "spaces", len(due)-len(failed))
	}
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}
