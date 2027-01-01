package chat

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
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
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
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
	// spareSearchCandidates is how many candidates a search asks for beyond the hits it needs (findMessages): some fall
	// away, such as a copy whose original is gone.
	spareSearchCandidates = 50
	// moreSearchCandidates is how many follow if those were not enough: where many copies fell away, or while the search
	// index of the space is not complete yet and its candidates know nothing of the member and the filters. They cost
	// some milliseconds, and spare most searches the query that reads much of the space.
	moreSearchCandidates = 2000

	// MaxRankedSearchResults is how many hits are ranked by relevance: the latest ones. Clients read it from x-limits of
	// openapi/openapi.yaml; a test keeps both in step.
	MaxRankedSearchResults = 500

	// SearchSweepInterval is how often worker looks for messages that are not in the search index yet.
	SearchSweepInterval = 15 * time.Minute
	searchIndexBatch    = 500
	// searchIndexRounds bounds how much of a space one run of a job writes; what is left follows in the
	// next.
	searchIndexRounds  = 100
	searchSweepSpaces  = 100
	searchIndexTimeout = 10 * time.Minute
	// searchFillTime is how long one run of the sweep copies entries into the partitions, a batch of searchFillBatch at a
	// time. It ends in time for the run to end well, and before the next one begins; that one goes on.
	searchFillTime  = 8 * time.Minute
	searchFillBatch = 1000
	// searchFillRest is how many times as long as a batch took nothing is copied after it, for the reason an import rests
	// (imports.writeRest): whoever sends a message waits for the same disk.
	searchFillRest = 3
)

// How a search weighs its hits when it orders them by relevance (docs/specification.md 5.11). None of it is measured:
// a rank only has to put the hits of one search in order.
const (
	// rankNormalization is how ts_rank_cd scales its rank r, which grows with how often the words occur and how close
	// together they stand: 32 is r/(r+1). One word is worth 0.09, said twice 0.17, ten times 0.5, and never more than 1:
	// a pasted log that repeats it a thousand times counts about ten times as much as a passing mention, not a thousand
	// times. The length of the message does not count: whoever writes at length about something says it more often.
	rankNormalization = 32
	// rankHalfLife is the age at which a hit is worth half as much as a new one. After a year, a message that says the
	// word twice stands level with a new one that says it once. Within a few weeks age hardly weighs anything and only
	// decides between hits that match about equally well, and the ten times above outweigh a little more than three
	// years.
	rankHalfLife = 365 * 24 * time.Hour
	// leastRank stands in for the rank of a hit without any word of the query, as when it only excludes words: far below
	// that of every other.
	leastRank = 1e-9
	// beginningRelevance is what a hit gets that has only the beginning of a word where others have the word: it stands
	// behind all of them, however old they are. A relevance is a logarithm plus an age in years, and those stay within a
	// few hundred. Hits on the word keep the relevance they had before the search knew beginnings, and with it their place
	// in the cursors of the release before.
	beginningRelevance = -1000
)

// index writes the entries of messages in the search index anew, and has them written to that of the search engine: after
// one was stored, with its files, and after its text changed.
func (s *Service) index(ctx context.Context, scope *tenant.Scope, messages ...dbgen.Message) error {
	if err := s.indexHere(ctx, scope, messages...); err != nil {
		return err
	}
	return queueForIndex(ctx, scope, s.jobs, idsOf(messages))
}

// indexHere is index for PostgreSQL alone. It runs in the transaction of the change, or in one of the jobs that write
// the index of a space. The caller holds the messages since a statement before this and gives them as that one read them:
// the texts they forward are read here, and nobody clears one meanwhile (IndexMessages). The language is the one the
// space has at the moment of writing: one read at the start of the transaction may have changed since
// (docs/specification.md 3.12).
func (s *Service) indexHere(ctx context.Context, scope *tenant.Scope, messages ...dbgen.Message) error {
	ids := idsOf(messages)
	texts, err := scope.Queries.ListForwardedTexts(ctx, dbgen.ListForwardedTextsParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return fmt.Errorf("load forwarded texts: %w", err)
	}
	forwarded := make(map[uuid.UUID]string, len(texts))
	for _, text := range texts {
		forwarded[text.MessageID] = text.Body
	}
	// Never nil: that would be null, and every entry would say that nobody has looked for links yet.
	withLink := []uuid.UUID{}
	for _, message := range messages {
		// Whether a preview is fetched for it, and what becomes of that, is not asked here (3.20).
		if links, _ := s.linksOf(scope, message.Body, forwarded[message.ID]); len(links) > 0 {
			withLink = append(withLink, message.ID)
		}
	}
	err = scope.Queries.IndexMessages(ctx, dbgen.IndexMessagesParams{SpaceID: scope.Space.ID, Ids: ids, WithLink: withLink})
	if err != nil {
		return fmt.Errorf("write search index: %w", err)
	}
	return nil
}

// SearchFilter narrows a search: to a conversation, to what one member wrote, to a time, to messages
// that carry a file or a link, to replies.
type SearchFilter struct {
	ConversationID *uuid.UUID
	AuthorID       *uuid.UUID
	Since          *time.Time
	Until          *time.Time
	HasFile        bool
	HasLink        bool
	InThreads      bool
}

// searchCursor is the place after a page of the newest first: the ID of its last message.
type searchCursor struct {
	ID uuid.UUID `json:"i"`
}

// rankedCursor is the place after a page of the most relevant first: the relevance of its last hit and its ID, the two
// that sort the list. As a number, the place would be another one as soon as a hit before it is deleted. Newest is the
// newest hit that was found, even if it was not ranked any more: the next page ranks what there was up to that one, so
// that messages written in the meantime do not push others out of the latest ones.
//
// A list that the search engine began also carries the worth its last hit has there, how many hits it has shown, and
// whether there are more than are listed; with Relevance, PostgreSQL goes on where the engine cannot. It then looks only
// at what is older than Before, if there is one: the engine puts some hits in the order of their age alone. Its own
// cursors go on counting, so that the list ends where every other one does, but carry no Worth: the engine cannot go on
// with them.
type rankedCursor struct {
	Relevance float64   `json:"r"`
	MessageID uuid.UUID `json:"m"`
	Newest    uuid.UUID `json:"n"`
	Worth     *float64  `json:"w,omitempty"`
	Listed    int       `json:"l,omitempty"`
	Truncated bool      `json:"t,omitempty"`
	// Before is a pointer because an ID is never empty.
	Before *uuid.UUID `json:"b,omitempty"`
}

// precedes says whether a hit comes behind the place.
func (c rankedCursor) precedes(hit dbgen.RankMessagesRow) bool {
	if hit.Relevance != c.Relevance {
		return hit.Relevance < c.Relevance
	}
	return bytes.Compare(hit.MessageID[:], c.MessageID[:]) < 0
}

// following returns the ID right behind another one: everything before it is that one and what is older.
func following(id uuid.UUID) uuid.UUID {
	for i := len(id) - 1; i >= 0; i-- {
		id[i]++
		if id[i] != 0 {
			break
		}
	}
	return id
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

// findMessages returns the IDs of the latest messages of a search before search.BeforeID, at most search.MaxRows. The
// latest messages with its words in the conversations of the member come from the search index, as candidates, and a
// query under row-level security picks those the member finds: in such a query itself, PostgreSQL cannot use the index
// (docs/specification.md 5.11). Fewer candidates than asked for are all there are. If there are more and those found are
// not enough, a second, larger batch follows, and then, because hardly any of them is a hit, SearchMessages goes on
// behind the last candidate: more candidates would mostly be read in vain, and it may start from the conversations.
//
// The statements run under READ COMMITTED, so each sees what was committed before it. A message that is edited between
// them and only then has the words is no candidate, and one that loses them is no hit any more: the page can miss a
// hit until the next search. Nothing is returned that the member may not read: every ID comes from a statement that
// checks it.
func findMessages(ctx context.Context, queries *dbgen.Queries, search dbgen.SearchMessagesParams) ([]uuid.UUID, error) {
	var found []uuid.UUID
	for _, most := range []int32{search.MaxRows + spareSearchCandidates, moreSearchCandidates} {
		candidates, err := queries.SearchCandidates(ctx, dbgen.SearchCandidatesParams{
			Words:          search.Words,
			MemberID:       search.MemberID,
			ConversationID: search.ConversationID,
			AuthorID:       search.AuthorID,
			Since:          search.Since,
			Until:          search.Until,
			HasFile:        search.HasFile,
			HasLink:        search.HasLink,
			InThreads:      search.InThreads,
			BeforeID:       search.BeforeID,
			MaxRows:        most,
		})
		if err != nil {
			return nil, err
		}
		if len(candidates) == 0 {
			return found, nil
		}
		among, err := queries.SearchAmongCandidates(ctx, dbgen.SearchAmongCandidatesParams{
			SearchLanguage: search.SearchLanguage,
			Words:          search.Words,
			MemberID:       search.MemberID,
			SpaceID:        search.SpaceID,
			Candidates:     candidates,
			ConversationID: search.ConversationID,
			AuthorID:       search.AuthorID,
			Since:          search.Since,
			Until:          search.Until,
			HasFile:        search.HasFile,
			HasLink:        search.HasLink,
			InThreads:      search.InThreads,
			MaxRows:        search.MaxRows,
		})
		if err != nil {
			return nil, err
		}
		found = append(found, among...)
		search.MaxRows -= int32(len(among))
		if search.MaxRows == 0 || len(candidates) < int(most) {
			return found, nil
		}
		search.BeforeID = candidates[len(candidates)-1]
	}
	rest, err := queries.SearchMessages(ctx, search)
	if err != nil {
		return nil, err
	}
	return append(found, rest...), nil
}

// searchStart reads the cursor of a search in the given order: before which message to look for hits, and behind which
// place of the ranked ones, nil for the start. A cursor of the other order is refused like one no list has handed out.
func searchStart(sort openapi.SearchSort, cursor *string) (before uuid.UUID, behind *rankedCursor, err error) {
	if cursor == nil || *cursor == "" {
		// Before everything: behind any id.
		return uuid.Max, nil, nil
	}
	if sort == openapi.Relevance {
		var place rankedCursor
		if err := page.Decode(cursor, &place); err != nil {
			return uuid.Nil, nil, err
		}
		if place.MessageID == uuid.Nil || place.Newest == uuid.Nil || place.Listed < 0 || place.Listed > MaxRankedSearchResults {
			return uuid.Nil, nil, page.InvalidCursor()
		}
		before = following(place.Newest)
		if place.Before != nil && compareIDs(*place.Before, before) < 0 {
			before = *place.Before
		}
		return before, &place, nil
	}
	var place searchCursor
	if err := page.Decode(cursor, &place); err != nil {
		return uuid.Nil, nil, err
	}
	if place.ID == uuid.Nil {
		return uuid.Nil, nil, page.InvalidCursor()
	}
	return place.ID, nil, nil
}

// searchPage is what a page of a search consists of before its messages are read.
type searchPage struct {
	ids  []uuid.UUID
	next *string
	// truncated says that there are more hits than those that were ranked.
	truncated bool
}

// newestFirst finds the page of a search in the order of time, size messages before search.BeforeID.
func newestFirst(ctx context.Context, queries *dbgen.Queries, search dbgen.SearchMessagesParams, size int) (searchPage, error) {
	search.MaxRows = int32(size + 1)
	found, err := findMessages(ctx, queries, search)
	if err != nil {
		return searchPage{}, err
	}
	ids, more := page.Next(found, size)
	result := searchPage{ids: ids}
	if more {
		result.next, err = page.Encode(searchCursor{ID: ids[len(ids)-1]})
	}
	return result, err
}

// rank returns messages in the order of their relevance for a search. One without any word of the search counts as if its
// rank were least.
func rank(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, language string, words searchWords, ids []uuid.UUID, least float32) ([]dbgen.RankMessagesRow, error) {
	return queries.RankMessages(ctx, dbgen.RankMessagesParams{
		SpaceID:         spaceID,
		Ids:             ids,
		SearchLanguage:  language,
		Words:           words.any,
		Whole:           words.whole,
		Beginning:       beginningRelevance,
		Normalization:   rankNormalization,
		LeastRank:       least,
		HalfLifeSeconds: rankHalfLife.Seconds(),
	})
}

// mostRelevantFirst finds the page of a search in the order of relevance, behind a place or, without one, from the start.
// It ranks the latest hits the member finds, so what they may not read moves nothing and is not counted. Those that have
// the last word as a word come before those that only have its beginning, and are not left out for them: if there are more
// hits than are ranked, older ones with the word take the place of the oldest without it.
func mostRelevantFirst(ctx context.Context, queries *dbgen.Queries, search dbgen.SearchMessagesParams, words searchWords, behind *rankedCursor, size int) (searchPage, error) {
	search.MaxRows = MaxRankedSearchResults + 1
	found, err := findMessages(ctx, queries, search)
	if err != nil || len(found) == 0 {
		return searchPage{truncated: behind != nil && behind.Truncated}, err
	}
	next := rankedCursor{Newest: found[0]}
	latest, truncated := page.Next(found, MaxRankedSearchResults)
	ranked, err := rank(ctx, queries, search.SpaceID, search.SearchLanguage, words, latest, leastRank)
	if err != nil {
		return searchPage{}, err
	}
	var begun []uuid.UUID
	for _, hit := range ranked {
		if !hit.Whole {
			begun = append(begun, hit.MessageID)
		}
	}
	if truncated && len(begun) > 0 {
		before := search
		before.Words, before.BeforeID, before.MaxRows = words.whole, latest[len(latest)-1], int32(len(begun))
		older, err := findMessages(ctx, queries, before)
		if err != nil {
			return searchPage{}, err
		}
		if len(older) > 0 {
			slices.SortFunc(begun, compareIDs)
			left := begun[:len(older)]
			latest = slices.DeleteFunc(latest, func(id uuid.UUID) bool { return slices.Contains(left, id) })
			if ranked, err = rank(ctx, queries, search.SpaceID, search.SearchLanguage, words, append(latest, older...), leastRank); err != nil {
				return searchPage{}, err
			}
		}
	}
	if behind != nil {
		ranked = slices.DeleteFunc(ranked, func(hit dbgen.RankMessagesRow) bool { return !behind.precedes(hit) })
		if behind.Listed > 0 {
			// The engine began this list and has shown some of the hits it ends with.
			room := MaxRankedSearchResults - behind.Listed
			truncated = truncated || behind.Truncated || len(ranked) > room
			ranked = ranked[:min(len(ranked), room)]
			next.Listed, next.Truncated = behind.Listed+min(size, len(ranked)), truncated
		}
	}
	hits, more := page.Next(ranked, size)
	result := searchPage{ids: make([]uuid.UUID, len(hits)), truncated: truncated}
	for i, hit := range hits {
		result.ids[i] = hit.MessageID
	}
	if more {
		last := hits[len(hits)-1]
		next.Relevance, next.MessageID = last.Relevance, last.MessageID
		result.next, err = page.Encode(next)
	}
	return result, err
}

// searchRequest is what somebody searches for, checked.
type searchRequest struct {
	text   string
	filter SearchFilter
	order  openapi.SearchSort
	// before is the message whose predecessors are looked at, behind the place a ranked list goes on from, nil for its
	// start (searchStart).
	before uuid.UUID
	behind *rankedCursor
	size   int
}

// searcher answers a search. There are two: databaseSearch, which every installation has, and engineSearch, for one with
// a search engine (docs/specification.md 5.11). A table of cases holds both to the same rules.
type searcher interface {
	page(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, request searchRequest) (openapi.SearchResultList, error)
}

// SearchMessages returns a page of the messages of a space that match a query, the latest or the most relevant first.
// It finds only what the acting member may read: messages of conversations they belong to.
//
// The search engine answers if the installation has one and its index is up to date, and PostgreSQL otherwise: a search
// costs the reader at most enginePatience more when the engine fails, and the next ones nothing for a while. A list that
// PostgreSQL has begun, it also ends: the two order hits a little differently.
func (s *Service) SearchMessages(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, query string, filter SearchFilter, sort *openapi.SearchSort, cursor *string, limit *int) (openapi.SearchResultList, error) {
	request, err := readSearch(query, filter, sort, cursor, limit)
	if err != nil {
		return openapi.SearchResultList{}, err
	}
	var database, engine searcher = databaseSearch{s}, engineSearch{s, s.engine}
	if s.engine == nil {
		return database.page(ctx, who, spaceID, request)
	}
	if s.engine.Ready() && (request.behind == nil || request.behind.Worth != nil) {
		list, err := engine.page(ctx, who, spaceID, request)
		var failure engineFailure
		if !errors.As(err, &failure) {
			if err == nil {
				s.engine.Answered(searchengine.AnsweredHere)
			}
			return list, err
		}
		s.engine.Pause(ctx, failure.error)
	}
	list, err := database.page(ctx, who, spaceID, request)
	if err == nil {
		s.engine.Answered(searchengine.AnsweredByDatabase)
	}
	return list, err
}

func readSearch(query string, filter SearchFilter, sort *openapi.SearchSort, cursor *string, limit *int) (searchRequest, error) {
	request := searchRequest{filter: filter, order: openapi.Newest}
	var err error
	if request.size, err = page.Limit(limit); err != nil {
		return request, err
	}
	fields := &validate.Fields{}
	request.text = SearchQuery(fields, "query", query)
	if !validate.Storable(filter.Since) {
		fields.Add("since", apierror.FieldInvalid)
	}
	if !validate.Storable(filter.Until) {
		fields.Add("until", apierror.FieldInvalid)
	}
	if sort != nil {
		request.order = *sort
	}
	if !request.order.Valid() {
		fields.Add("sort", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return request, err
	}
	request.before, request.behind, err = searchStart(request.order, cursor)
	return request, err
}

// databaseSearch is the search in PostgreSQL: whole words, in all their forms, and those that begin with the last one.
type databaseSearch struct{ service *Service }

func (d databaseSearch) page(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, request searchRequest) (openapi.SearchResultList, error) {
	var list openapi.SearchResultList
	filter := request.filter
	err := d.service.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SearchResultList{Items: []openapi.SearchResult{}}
		// Whoever names a conversation hears what reading it would say: that it does not exist, or that
		// they do not belong to it.
		if filter.ConversationID != nil {
			if _, err := readable(ctx, scope, *filter.ConversationID); err != nil {
				return err
			}
		}
		words, err := readWords(ctx, scope.Queries, scope.Space.SearchLanguage, request.text)
		if err != nil {
			return fmt.Errorf("read search: %w", err)
		}
		search := dbgen.SearchMessagesParams{
			SearchLanguage: scope.Space.SearchLanguage,
			Words:          words.any,
			MemberID:       scope.Member.ID,
			SpaceID:        spaceID,
			BeforeID:       request.before,
			ConversationID: filter.ConversationID,
			AuthorID:       filter.AuthorID,
			Since:          filter.Since,
			Until:          filter.Until,
			HasFile:        filter.HasFile,
			HasLink:        filter.HasLink,
			InThreads:      filter.InThreads,
		}
		var hits searchPage
		if request.order == openapi.Relevance {
			hits, err = mostRelevantFirst(ctx, scope.Queries, search, words, request.behind, request.size)
		} else {
			hits, err = newestFirst(ctx, scope.Queries, search, request.size)
		}
		if err != nil {
			return fmt.Errorf("search messages: %w", err)
		}
		list.NextCursor, list.Truncated = hits.next, hits.truncated
		list.Items, err = d.service.searchResults(ctx, scope, words.any, searchengine.Query{}, hits.ids)
		return err
	})
	return list, err
}

// searchResults reads the hits of a page, in this order, with the words in them that matched: those PostgreSQL finds for
// words, a query as readWords returns it, and those that hold a word of parts. Whoever does not belong to a conversation
// any more gets no hit of it.
func (s *Service) searchResults(ctx context.Context, scope *tenant.Scope, words string, parts searchengine.Query, ids []uuid.UUID) ([]openapi.SearchResult, error) {
	results := []openapi.SearchResult{}
	if len(ids) == 0 {
		return results, nil
	}
	rows, err := scope.Queries.ListSearchHits(ctx, dbgen.ListSearchHitsParams{
		SearchLanguage: scope.Space.SearchLanguage,
		Words:          words,
		MarkStart:      markStart,
		MarkEnd:        markEnd,
		MemberID:       scope.Member.ID,
		SpaceID:        scope.Space.ID,
		Ids:            ids,
	})
	if err != nil {
		return nil, fmt.Errorf("load hits: %w", err)
	}
	found := make([]dbgen.Message, 0, len(rows))
	for _, row := range rows {
		found = append(found, row.Message)
	}
	messages, err := s.present(ctx, scope, found)
	if err != nil {
		return nil, err
	}
	for i, row := range rows {
		matches := matchesIn(row.Marked)
		for _, word := range parts.MatchedWords(unmarked.Replace(row.Marked), maxSearchMatches) {
			if len(matches) == maxSearchMatches {
				break
			}
			if !slices.ContainsFunc(matches, func(match string) bool { return strings.EqualFold(match, word) }) {
				matches = append(matches, word)
			}
		}
		results = append(results, openapi.SearchResult{Message: messages[i], Matches: matches})
	}
	return results, nil
}

// unmarked takes the marks of matchesIn out of a text.
var unmarked = strings.NewReplacer(markStart, "", markEnd, "")

// SearchLanguageChanged has the search index of a space written anew: its words are stemmed in the
// language the space had when they were stored.
func (s *Service) SearchLanguageChanged(ctx context.Context, change Change) error {
	if _, err := s.jobs.InsertTx(ctx, change.Tx, SearchIndexArgs{SpaceID: change.SpaceID}, nil); err != nil {
		return fmt.Errorf("queue search index: %w", err)
	}
	return nil
}

// indexSpace writes messages of a space into the search index, in the order of their ids from after on:
// all of them, or only those of which it does not know everything yet. Each batch is a transaction of its own and reads
// the language the space has then. It returns the last message it wrote and whether it reached the end.
//
// The batch locks its messages (LockMessagesToIndex), in the order of their ids, without the lock of their
// conversations, and writes their rows in the index with the statements after that. That is the order of who edits
// or deletes, who holds the conversation, then the message, then its row in the index: whoever comes second waits, and
// the batch writes what is there after the wait: a deleted message not at all, and of a copy that was cleared
// (clearForwards) only the comment. Nothing here waits for a conversation, and two batches take the messages they share
// in the same order.
func (s *Service) indexSpace(ctx context.Context, spaceID, after uuid.UUID, onlyMissing bool, rounds int) (uuid.UUID, bool, error) {
	for range rounds {
		var batch []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			var err error
			if onlyMissing {
				batch, err = scope.Queries.ListMessagesMissingInIndex(ctx, dbgen.ListMessagesMissingInIndexParams{
					SpaceID: spaceID, After: after, MaxRows: searchIndexBatch,
				})
			} else {
				batch, err = scope.Queries.ListMessagesToIndex(ctx, dbgen.ListMessagesToIndexParams{
					SpaceID: spaceID, After: after, MaxRows: searchIndexBatch,
				})
			}
			if err != nil {
				return fmt.Errorf("list messages to index: %w", err)
			}
			if len(batch) == 0 {
				return nil
			}
			messages, err := scope.Queries.LockMessagesToIndex(ctx, dbgen.LockMessagesToIndexParams{SpaceID: spaceID, Ids: batch})
			if err != nil {
				return fmt.Errorf("lock messages to index: %w", err)
			}
			// The search engine has the words in both languages, so the one of the space makes no difference there. A
			// message that is not in the search yet is not in its index either.
			write := s.indexHere
			if onlyMissing {
				write = s.index
			}
			if err := write(ctx, scope, messages...); err != nil {
				return err
			}
			if err := scope.Queries.MarkMessagesIndexed(ctx, dbgen.MarkMessagesIndexedParams{SpaceID: spaceID, Ids: idsOf(messages)}); err != nil {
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

// fillPartitions copies the entries of a space from before migration 00109 into the partitions of the search index, in the
// order of their messages, until the space is complete or the time is up. The space is searched in the partitions from
// then on. A batch is a transaction of its own and notes how far it came, so that whoever comes next goes on there: a
// run after this one, or the same one again. What is written meanwhile, triggers bring over.
//
// A batch holds its messages before it reads their entries, like indexSpace: whoever edits or deletes one of them has
// done so before, and the batch copies what is there after that, or waits for the batch, and the triggers find the copy.
//
// It says whether it copied the last entry: not if the time is up, or if somebody else has the space in hand.
func (s *Service) fillPartitions(ctx context.Context, spaceID uuid.UUID, until time.Time) (complete bool, err error) {
	for time.Now().Before(until) {
		began, taken := time.Now(), false
		err = s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			complete, taken = false, false
			after, err := scope.Queries.TakeSearchToFill(ctx, spaceID)
			if errors.Is(err, pgx.ErrNoRows) {
				// Complete already, or in the hands of somebody else.
				return nil
			}
			if err != nil {
				return fmt.Errorf("take the space: %w", err)
			}
			taken = true
			batch, err := scope.Queries.ListSearchEntriesToFill(ctx, dbgen.ListSearchEntriesToFillParams{
				SpaceID: spaceID, After: after, MaxRows: searchFillBatch,
			})
			if err != nil {
				return fmt.Errorf("list entries: %w", err)
			}
			if len(batch) > 0 {
				messages, err := scope.Queries.LockMessagesToIndex(ctx, dbgen.LockMessagesToIndexParams{SpaceID: spaceID, Ids: batch})
				if err != nil {
					return fmt.Errorf("lock messages: %w", err)
				}
				if err := scope.Queries.FillSearchEntries(ctx, dbgen.FillSearchEntriesParams{SpaceID: spaceID, Ids: idsOf(messages)}); err != nil {
					return fmt.Errorf("copy entries: %w", err)
				}
			}
			if len(batch) < searchFillBatch {
				if err := scope.Queries.CompleteSearchToFill(ctx, spaceID); err != nil {
					return fmt.Errorf("note that the space is complete: %w", err)
				}
				complete = true
				return nil
			}
			err = scope.Queries.NoteSearchFilled(ctx, dbgen.NoteSearchFilledParams{SpaceID: spaceID, FilledUpto: batch[len(batch)-1]})
			if err != nil {
				return fmt.Errorf("note how far the space is: %w", err)
			}
			return nil
		})
		if errors.Is(err, tenant.ErrSpaceGone) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if complete || !taken {
			return complete, nil
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(searchFillRest * time.Since(began)):
		}
	}
	return false, nil
}

// fillAllPartitions fills the spaces that are not complete yet, one after the other, until the time is up or the job ends. If
// one fails, the others are still filled.
func (s *Service) fillAllPartitions(ctx context.Context, until time.Time) error {
	var failed []error
	filled := 0
	due := []uuid.UUID{uuid.Nil}
	for len(due) > 0 && time.Now().Before(until) && ctx.Err() == nil {
		after := due[len(due)-1]
		// The question runs across spaces, so the schema answers it through a function of its own.
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			var err error
			due, err = queries.SpacesToFill(ctx, dbgen.SpacesToFillParams{After: after, MaxRows: searchSweepSpaces})
			return err
		})
		if err != nil {
			failed = append(failed, fmt.Errorf("list spaces to fill: %w", err))
			break
		}
		for _, spaceID := range due {
			complete, err := s.fillPartitions(ctx, spaceID, until)
			if err != nil {
				failed = append(failed, fmt.Errorf("fill the search index of space %s: %w", spaceID, err))
			}
			if complete {
				filled++
			}
			if ctx.Err() != nil || !time.Now().Before(until) {
				break
			}
		}
	}
	if filled > 0 {
		slog.InfoContext(ctx, "search index copied into its partitions", "spaces", filled)
	}
	return errors.Join(failed...)
}

// SearchSweepArgs writes into the search index what is not in it yet: the messages from before there was
// a search, those from before it knew about links, what a pod of the release before stores while a rollout runs, and
// into its partitions the entries from before there were any. The job is periodic and carries nothing.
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
	until := time.Now().Add(searchFillTime)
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
	failed = append(failed, s.fillAllPartitions(ctx, until))
	// What failed is tried again with the next run; it did not hold up the others.
	return errors.Join(failed...)
}
