package chat

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	// enginePatience is how long a search waits for the search engine in all, before PostgreSQL answers instead.
	enginePatience = time.Second
	// spareHits is how many more hits the engine is asked for than a page needs: some may be gone since it wrote them.
	spareHits = 5
	// beyondRanks is a relevance below that of every hit of PostgreSQL: a list that goes on behind it has ended.
	beyondRanks = -1e9
	// behindWholeWords is a relevance below that of every hit on the whole words and above that of every other
	// (beginningRelevance).
	behindWholeWords = beginningRelevance / 2
)

// engineFailure is an error of the search engine. PostgreSQL then answers the search.
type engineFailure struct{ error }

func (f engineFailure) Unwrap() error { return f.error }

// engineSearch is the search with the search engine (docs/specification.md 5.11): what PostgreSQL finds, and words
// inside other words. The engine says which messages match and in which order; everything else is up to PostgreSQL:
// which conversations are looked at, before, and whether the member finds each hit, after. The engine is asked between
// two transactions, never within one.
type engineSearch struct {
	service *Service
	engine  *searchengine.Engine
}

func (e engineSearch) page(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, request searchRequest) (openapi.SearchResultList, error) {
	list := openapi.SearchResultList{Items: []openapi.SearchResult{}, PartsOfWords: true}
	search, err := e.prepare(ctx, who, spaceID, request)
	if err != nil {
		return list, err
	}
	if search.Query.Empty() || len(search.Conversations) == 0 {
		return list, nil
	}
	size, listed := request.size, 0
	if search.Ranked {
		search.Count = MaxRankedSearchResults + 1
		if request.behind != nil {
			listed = request.behind.Listed
		}
		// The list ends with the best ones, however many there are.
		size = min(size, MaxRankedSearchResults-listed)
	}
	hits, total, err := e.find(ctx, who, search, size+1)
	if err != nil {
		return list, err
	}
	hits, more := page.Next(hits, size)
	list.Truncated = total > MaxRankedSearchResults
	if listed+len(hits) == MaxRankedSearchResults {
		more = false
	}
	err = e.service.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list.NextCursor = nil
		if len(hits) == 0 {
			list.Items = []openapi.SearchResult{}
			return nil
		}
		words, err := readWords(ctx, scope.Queries, search.Language, request.text)
		if err != nil {
			return fmt.Errorf("read search: %w", err)
		}
		// What only begins with a word is among the parts.
		if list.Items, err = e.service.searchResults(ctx, scope, words.whole, search.Query, idsOfPlaces(hits)); err != nil {
			return err
		}
		if more {
			list.NextCursor, err = cursorBehind(ctx, scope, words, search, hits[len(hits)-1], list, listed+len(hits))
		}
		return err
	})
	return list, err
}

// cursorBehind is the cursor of the page after hit, the last one of a page of list, which has shown listed hits by then.
// PostgreSQL goes on with it where the engine cannot, so it carries the place the hit has there as well. A hit with only
// a part of a word has none if the part is not the beginning. It gets that of a message that says the word as often, so
// that the list goes on among the beginnings.
func cursorBehind(ctx context.Context, scope *tenant.Scope, words searchWords, search searchengine.Search, hit searchengine.Place, list openapi.SearchResultList, listed int) (*string, error) {
	if !search.Ranked {
		return page.Encode(searchCursor{ID: hit.ID})
	}
	behind := rankedCursor{
		Relevance: beyondRanks, MessageID: hit.ID, Newest: *search.Newest, Worth: &hit.Worth, Listed: listed, Truncated: list.Truncated,
	}
	// A message that is not there has just been deleted, or the member has just left its conversation. An ID begins with
	// the time as well.
	at := time.Unix(hit.ID.Time().UnixTime())
	if last := len(list.Items) - 1; last >= 0 && list.Items[last].Message.Id == hit.ID {
		at = list.Items[last].Message.CreatedAt
	}
	if hit.Inside() && search.Query.PartsByAge() {
		// The list has shown every hit on the whole words, and of the beginnings those that are newer than this hit, or
		// than what is worth as much by its age.
		before := hit.ID
		if !hit.ByAge(at) {
			before = lastIDOf(hit.WorthLessUntil())
		}
		behind.Relevance, behind.Before = behindWholeWords, &before
		return page.Encode(behind)
	}
	least := float32(leastRank)
	if hit.Inside() {
		least = hit.Rank(at)
	}
	ranked, err := rank(ctx, scope.Queries, search.Space, search.Language, words, []uuid.UUID{hit.ID}, least)
	if err != nil {
		return nil, err
	}
	// Of a deleted message, PostgreSQL knows no place, and the list ends.
	if len(ranked) == 1 {
		behind.Relevance = ranked[0].Relevance
	}
	return page.Encode(behind)
}

// prepare makes the search for the engine: with the words the language of the space leaves of the query, in the
// conversations the member belongs to.
func (e engineSearch) prepare(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, request searchRequest) (searchengine.Search, error) {
	var search searchengine.Search
	filter := request.filter
	query := searchengine.Parse(request.text)
	err := e.service.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		search = searchengine.Search{
			Space: spaceID, Language: scope.Space.SearchLanguage,
			Author: filter.AuthorID, Since: filter.Since, Until: filter.Until,
			HasFile: filter.HasFile, HasLink: filter.HasLink, InThreads: filter.InThreads,
			Ranked: request.order == openapi.Relevance,
		}
		// As in databaseSearch.
		if filter.ConversationID != nil {
			if _, err := readable(ctx, scope, *filter.ConversationID); err != nil {
				return err
			}
		}
		texts := query.Texts()
		rows, err := scope.Queries.ListSearchWords(ctx, dbgen.ListSearchWordsParams{Words: texts, SearchLanguage: search.Language})
		if err != nil {
			return fmt.Errorf("read words of the search: %w", err)
		}
		words := make([][]searchengine.Word, len(texts))
		for _, row := range rows {
			words[row.Number-1] = append(words[row.Number-1], searchengine.Word{Text: row.Word, Place: int(row.Place)})
		}
		search.Query = query.Analyze(words)
		search.Conversations, err = scope.Queries.ListSearchedConversations(ctx, dbgen.ListSearchedConversationsParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, ConversationID: filter.ConversationID,
		})
		if err != nil {
			return fmt.Errorf("list conversations to search: %w", err)
		}
		return nil
	})
	if err != nil {
		return search, err
	}
	switch {
	case !search.Ranked:
		if request.before != uuid.Max {
			search.Behind = &searchengine.Place{ID: request.before}
		}
	case request.behind != nil:
		search.Newest = &request.behind.Newest
		search.Behind = &searchengine.Place{Worth: *request.behind.Worth, ID: request.behind.MessageID}
	default:
		// The next pages rank what there is now, without what is written meanwhile.
		latest := lastIDOf(e.service.now())
		search.Newest = &latest
	}
	return search, nil
}

// lastIDOf is the highest ID a message of this moment can have (UUIDv7 begins with the milliseconds).
func lastIDOf(at time.Time) uuid.UUID {
	id := uuid.Max
	var milliseconds [8]byte
	binary.BigEndian.PutUint64(milliseconds[:], uint64(at.UnixMilli()))
	copy(id[:6], milliseconds[2:])
	return id
}

// find returns the first hits of a search that the member finds, most at most, and how many hits there are in all, as
// far as the search counts them.
func (e engineSearch) find(ctx context.Context, who tenant.Principal, search searchengine.Search, most int) ([]searchengine.Place, int, error) {
	waiting, cancel := context.WithTimeout(ctx, enginePatience)
	defer cancel()
	var hits []searchengine.Place
	total := 0
	for first := true; len(hits) < most; first = false {
		search.Size = most - len(hits) + spareHits
		found, err := e.engine.Find(waiting, search)
		if err != nil {
			return nil, 0, failureOf(ctx, err)
		}
		if first {
			total = found.Total
		}
		if len(found.Hits) == 0 {
			break
		}
		readable, gone, err := e.check(ctx, who, search, found.Hits)
		if err != nil {
			return nil, 0, err
		}
		last := found.Hits[len(found.Hits)-1]
		ended := len(found.Hits) < search.Size
		if len(gone) > 0 {
			// What these forward is gone, and the index does not know it yet: they stand where their own text puts them, if
			// it puts them anywhere. One that now comes behind this batch is left out rather than told of by its old place.
			own, err := e.engine.FindOwn(waiting, search, gone)
			if err != nil {
				return nil, 0, failureOf(ctx, err)
			}
			for _, hit := range own.Hits {
				if ended || compareHits(hit, last) <= 0 {
					readable = append(readable, hit)
				}
			}
			slices.SortFunc(readable, compareHits)
		}
		hits = append(hits, readable...)
		if ended {
			break
		}
		search.Behind = &last
	}
	return hits[:min(len(hits), most)], total, nil
}

// failureOf tells a failure of the engine from the end of ctx: whoever asked has gone, and nobody needs an answer.
func failureOf(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return engineFailure{err}
}

// compareHits puts the hits of a search in the order of the engine. Without an order by relevance, all are worth the
// same.
func compareHits(a, b searchengine.Place) int {
	if a.Worth != b.Worth {
		if a.Worth > b.Worth {
			return -1
		}
		return 1
	}
	return bytes.Compare(b.ID[:], a.ID[:])
}

// check asks PostgreSQL which of the hits the member finds now, and returns those of messages that still hold the text
// of an original that is gone apart from the others.
func (e engineSearch) check(ctx context.Context, who tenant.Principal, search searchengine.Search, found []searchengine.Place) ([]searchengine.Place, []uuid.UUID, error) {
	var readable []searchengine.Place
	var gone []uuid.UUID
	err := e.service.tenants.InSpace(ctx, who, search.Space, tenant.Live, func(scope *tenant.Scope) error {
		readable, gone = nil, nil
		rows, err := scope.Queries.CheckSearchHits(ctx, dbgen.CheckSearchHitsParams{
			SpaceID: search.Space, MemberID: scope.Member.ID, Ids: idsOfPlaces(found), HasFile: search.HasFile, HasLink: search.HasLink,
		})
		if err != nil {
			return fmt.Errorf("check hits: %w", err)
		}
		checked := make(map[uuid.UUID]bool, len(rows))
		for _, row := range rows {
			checked[row.ID] = row.ForwardGone
		}
		for _, hit := range found {
			forwardGone, ok := checked[hit.ID]
			switch {
			case !ok:
			case !forwardGone:
				readable = append(readable, hit)
			case !search.HasFile && !search.HasLink:
				gone = append(gone, hit.ID)
			}
		}
		return nil
	})
	return readable, gone, err
}

func idsOfPlaces(hits []searchengine.Place) []uuid.UUID {
	ids := make([]uuid.UUID, len(hits))
	for i, hit := range hits {
		ids[i] = hit.ID
	}
	return ids
}
