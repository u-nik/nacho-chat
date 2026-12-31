package searchengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/google/uuid"
)

// How a hit is weighed (docs/specification.md 5.11). Everything is taken from the message itself, never from others.
const (
	// wholeWords is what a hit with whole words is worth more than any with a part of one. What the rest is worth stays
	// below it until the year 2108.
	wholeWords = 128
	// distance is up to how many words may lie between those of a query for their closeness to count.
	distance = 50
	// scattered is what a word is worth, against one that stands next to the others, where several are searched for.
	scattered = 0.01
	// halfLife is the age at which a hit is worth half as much as a new one, as in PostgreSQL (rankHalfLife in
	// internal/chat).
	halfLife = 365 * 24 * time.Hour
	// before is how many half-lives lie before 2010: an older message counts as one from there, and nothing falls below
	// zero, which OpenSearch refuses.
	before = 40
	// leastRank stands in for the rank of a hit without any word of the query, as in internal/chat.
	leastRank = 1e-9
)

// weigh turns the sum of the occurrences, one that stands by itself being 1, into the worth of a hit: 0.1 for each,
// scaled as r/(r+1), as ts_rank_cd does it, and then as a logarithm, in which an age is a sum.
const weigh = `double r = 0.1 * _score;
double worth = Math.log(Math.max(r / (r + 1), params.least)) / Math.log(2) - Math.log(params.least) / Math.log(2);
return params.whole + Math.max(0, worth + doc['at'].value / params.half_life - params.before);`

// Relevance is the relevance PostgreSQL gives a hit of about this worth (RankMessages), for a list that one of the two
// began and the other goes on with. It reports false for one with only a part of a word: PostgreSQL finds none of these,
// and all it finds comes before.
func Relevance(worth float64) (float64, bool) {
	return worth - wholeWords + math.Log2(leastRank) + before, worth >= wholeWords
}

// Search is a search in the messages of a space.
type Search struct {
	Space uuid.UUID
	// Conversations are those the member may read. No other message is found, counted or weighed.
	Conversations []uuid.UUID
	Query         Query
	// Language is the search language of the space, "de" or "en".
	Language  string
	Author    *uuid.UUID
	Since     *time.Time
	Until     *time.Time
	HasFile   bool
	HasLink   bool
	InThreads bool
	// Ranked puts the most relevant first instead of the newest.
	Ranked bool
	// Newest leaves out what is newer than this message.
	Newest *uuid.UUID
	// Behind is the place the hits come after; nil for the start.
	Behind *Place
	// Size is how many hits to return, Count up to how many to count.
	Size  int
	Count int
}

// Place is where a hit stands: by its worth, where a search is ranked, then by its ID, the highest first.
type Place struct {
	Worth float64
	ID    uuid.UUID
}

// Found is what a search finds, in order.
type Found struct {
	Hits []Place
	// Total is how many there are, at most Search.Count.
	Total int
}

// Find asks the index.
func (e *Engine) Find(ctx context.Context, search Search) (Found, error) {
	return e.ask(ctx, search, []string{own, forwarded}, nil)
}

// FindOwn asks the index which of these messages it finds by their own text alone, without that of a message they
// forward, and where they stand then.
func (e *Engine) FindOwn(ctx context.Context, search Search, ids []uuid.UUID) (Found, error) {
	search.Behind, search.Size, search.Count = nil, len(ids), 0
	return e.ask(ctx, search, []string{own}, ids)
}

func (e *Engine) ask(ctx context.Context, search Search, texts []string, among []uuid.UUID) (Found, error) {
	var answer struct {
		TimedOut bool `json:"timed_out"`
		Hits     struct {
			Total struct {
				Value int `json:"value"`
			} `json:"total"`
			Hits []struct {
				ID   uuid.UUID         `json:"_id"`
				Sort []json.RawMessage `json:"sort"`
			} `json:"hits"`
		} `json:"hits"`
	}
	query := url.Values{
		"routing": {search.Space.String()},
		// An answer of some of the shards would pass for the whole.
		"allow_partial_search_results": {"false"},
		"filter_path":                  {"timed_out,hits.total.value,hits.hits._id,hits.hits.sort"},
	}
	if err := e.client.Do(ctx, http.MethodPost, e.alias()+"/_search", query, request(ctx, search, texts, among), &answer); err != nil {
		return Found{}, fmt.Errorf("search: %w", err)
	}
	if answer.TimedOut {
		return Found{}, errors.New("search: OpenSearch ran out of time")
	}
	found := Found{Total: answer.Hits.Total.Value, Hits: make([]Place, 0, len(answer.Hits.Hits))}
	for _, hit := range answer.Hits.Hits {
		place := Place{ID: hit.ID}
		if search.Ranked {
			if len(hit.Sort) == 0 {
				return Found{}, errors.New("search: a hit without its place")
			}
			worth, err := strconv.ParseFloat(string(hit.Sort[0]), 64)
			if err != nil {
				return Found{}, fmt.Errorf("search: read worth of a hit: %w", err)
			}
			place.Worth = worth
		}
		found.Hits = append(found.Hits, place)
	}
	return found, nil
}

// request is the body of a search. Whatever somebody typed is a value in it and never read as a query.
func request(ctx context.Context, search Search, texts []string, among []uuid.UUID) object {
	filters := []object{
		{"term": object{fieldSpace: search.Space}},
		{"terms": object{fieldConversation: search.Conversations}},
	}
	if search.Author != nil {
		filters = append(filters, object{"term": object{fieldAuthor: *search.Author}})
	}
	// Both ends of the time come with microseconds at most, as PostgreSQL stores them; what is finer lies between two.
	if search.Since != nil {
		filters = append(filters, object{"range": object{fieldAt: object{"gte": ceilMicro(*search.Since)}}})
	}
	if search.Until != nil {
		filters = append(filters, object{"range": object{fieldAt: object{"lt": ceilMicro(*search.Until)}}})
	}
	for field, wanted := range map[string]bool{fieldFile: search.HasFile, fieldLink: search.HasLink, fieldThread: search.InThreads} {
		if wanted {
			filters = append(filters, object{"term": object{field: true}})
		}
	}
	if search.Newest != nil {
		place, _ := placeOf(*search.Newest)
		filters = append(filters, object{"range": object{"place": object{"lte": place}}})
	}
	if among != nil {
		filters = append(filters, object{"ids": object{"values": among}})
	}
	words := matching{language: search.Language, texts: texts}
	parts := words
	parts.inside = true

	body := object{"size": search.Size, "track_total_hits": false}
	if search.Count > 0 {
		body["track_total_hits"] = search.Count
	}
	if deadline, ok := ctx.Deadline(); ok {
		body["timeout"] = strconv.FormatInt(max(time.Until(deadline).Milliseconds(), 1), 10) + "ms"
	}
	order := []object{{"place": "desc"}, {"rest": "desc"}}
	var behind []any
	if search.Behind != nil {
		place, rest := placeOf(search.Behind.ID)
		behind = []any{place, rest}
	}
	if !search.Ranked {
		body["query"] = object{"bool": object{"filter": append(filters, parts.query(search.Query))}}
	} else {
		order = append([]object{{"_score": "desc"}}, order...)
		if search.Behind != nil {
			behind = append([]any{search.Behind.Worth}, behind...)
		}
		worth := []object{worthOf(words.query(search.Query), wholeWords)}
		if len(search.Query.parts()) > 0 {
			worth = append(worth, worthOf(parts.query(search.Query), 0))
		}
		// The better of the two counts.
		body["query"] = object{"bool": object{"filter": filters, "must": object{"dis_max": object{"queries": worth}}}}
	}
	body["sort"] = order
	if behind != nil {
		body["search_after"] = behind
	}
	return body
}

func ceilMicro(at time.Time) int64 {
	micros := at.UnixMicro()
	if at.Nanosecond()%1000 != 0 {
		micros++
	}
	return micros
}

func worthOf(query object, whole int) object {
	return object{"script_score": object{"query": query, "script": object{
		"source": weigh,
		"params": object{"whole": whole, "least": leastRank, "half_life": float64(halfLife.Microseconds()), "before": before},
	}}}
}

// matching says where and how the operands of a query are searched for.
type matching struct {
	language string
	// texts are the texts of a message that count: its own, that of the one it forwards.
	texts []string
	// inside finds words also inside other words.
	inside bool
}

func (m matching) query(query Query) object {
	groups := make([]object, len(query.Groups))
	for i, group := range query.Groups {
		groups[i] = m.group(group)
	}
	return anyOf(groups)
}

// group finds the messages with every operand of a group. Several words count by how close together they stand; that they
// occur at all then only decides between messages in which they stand apart.
func (m matching) group(operands []Operand) object {
	var wanted []Operand
	excluded := []object{}
	for _, operand := range operands {
		if operand.Excluded {
			// Only the word itself: "-board" does not leave out "dashboard".
			whole := m
			whole.inside = false
			excluded = append(excluded, whole.operand(operand, 1))
			continue
		}
		wanted = append(wanted, operand)
	}
	boost := 1.0
	if len(wanted) > 1 {
		boost = 1 / float64(len(wanted))
		if !m.inside {
			boost *= scattered
		}
	}
	must := make([]object, len(wanted))
	for i, operand := range wanted {
		must[i] = m.operand(operand, boost)
	}
	group := object{"must": must, "must_not": excluded}
	if len(wanted) > 1 && !m.inside {
		var words []Word
		for _, operand := range wanted {
			// One operand after the other, each with the places its words have among themselves.
			from := 0
			if len(words) > 0 {
				from = words[len(words)-1].Place
			}
			for _, word := range operand.Words {
				words = append(words, Word{Text: word.Text, Place: from + 1 + word.Place - operand.Words[0].Place})
			}
		}
		var close []object
		for _, text := range m.texts {
			close = append(close, object{"match_phrase": object{text + "_" + m.language: object{"query": placed(words), "slop": distance}}})
		}
		group["should"] = close
	}
	return object{"bool": group}
}

// operand finds the messages with one operand, in any of the texts.
func (m matching) operand(operand Operand, boost float64) object {
	var ways []object
	for _, text := range m.texts {
		field := text + "_" + m.language
		if words := placed(operand.Words); len(operand.Words) == 1 {
			ways = append(ways, object{"term": object{field: object{"value": words, "boost": boost}}})
		} else {
			ways = append(ways, object{"match_phrase": object{field: object{"query": words, "boost": boost}}})
		}
		if part := operand.part(); m.inside && part != "" {
			ways = append(ways, object{"match_phrase": object{text + partsSuffix: object{"query": part, "boost": boost}}})
		}
	}
	return anyOf(ways)
}

// anyOf finds what at least one of the queries finds.
func anyOf(queries []object) object {
	if len(queries) == 1 {
		return queries[0]
	}
	return object{"bool": object{"should": queries, "minimum_should_match": 1}}
}
