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
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// How a hit is weighed (docs/specification.md 5.11). Everything is taken from the message itself, never from others. The
// worth of a hit is the logarithm of its rank in PostgreSQL, a sum: what the words are worth (worthOfWords), and the age.
// Of both, the index knows the best in every stretch of messages, and OpenSearch passes over those in which nothing gets
// into the page. A script for every hit would take seconds for a word that stands in millions of messages.
const (
	// wholeWords is what a hit with whole words is worth more than any with a part of one. What the rest is worth stays
	// below it until the year 2115.
	wholeWords = 128
	// baseWorth keeps what words are worth above zero, which OpenSearch asks for, also at the greatest distance.
	baseWorth = 12
	// distance is up to how many words may lie between those of a query for their closeness to count.
	distance = 50
	// halfLife is the age at which a hit is worth half as much as a new one, as in PostgreSQL (rankHalfLife in
	// internal/chat).
	halfLife = 365 * 24 * time.Hour
)

// worthOfWords is the similarity of the index. A word that occurs in the message counts 0.1 each time, scaled as r/(r+1),
// as ts_rank_cd does it; several that stand apart count less the more lies between them (doc.freq). How often a word
// occurs elsewhere, and how long a text is, says nothing: what others wrote, in conversations somebody may not read,
// would show in the order otherwise.
var worthOfWords = fmt.Sprintf("double r = 0.1 * doc.freq; return query.boost * (%d + Math.log(r / (r + 1)) / Math.log(2));", baseWorth)

// agesFrom is the time from which on age counts. An older message counts as one from then.
var agesFrom = time.Date(2000, time.January, 1, 0, 0, 0, 0, time.UTC)

// ageOf is the age of a message as the index holds it: twice as much for every halfLife later. Its logarithm is what the
// age is worth.
func ageOf(at time.Time) float64 {
	return math.Exp2(max(at.Sub(agesFrom).Hours()/halfLife.Hours(), 0))
}

// byAge gives every message what its age is worth.
func byAge() object {
	return object{"rank_feature": object{"field": fieldAge, "boost": 1 / math.Ln2, "log": object{"scaling_factor": 1}}}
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

// Inside reports whether a ranked hit has only a part of a word: those with whole words come before.
func (p Place) Inside() bool { return p.Worth < wholeWords }

// indexed is an age as the index keeps it: a rank_feature has the first nine binary digits of a number, so the age of a
// message is known to a day or two. steps is how many of its steps to go up.
func indexed(age float64, steps uint32) float64 {
	return float64(math.Float32frombits((math.Float32bits(float32(age))>>15 + steps) << 15))
}

// ByAge reports whether a hit with only a part of a word, in a message of this time, counts by its age alone: where
// several words have to occur, the parts are worth nothing (matching.group).
func (p Place) ByAge(at time.Time) bool { return p.Worth-math.Log2(ageOf(at)) < baseWorth/2 }

// WorthLessUntil is the time before which a message is worth less than the hit by its age alone.
func (p Place) WorthLessUntil() time.Time {
	return agesFrom.Add(time.Duration(math.Log2(indexed(math.Exp2(p.Worth), 1)) * float64(halfLife)))
}

// Rank is the rank PostgreSQL gives the words of a message that says a word as often as this hit, in a message of this
// time, has it as a part: r/(r+1), with r a tenth of how often. A hit that counts by its age alone has a rank far below
// that of any word.
func (p Place) Rank(at time.Time) float32 {
	const (
		// word is the weight of a word in PostgreSQL, a number of single precision.
		word = float64(float32(0.1))
		// places is how many times PostgreSQL counts a word in a message.
		places = 255
	)
	rank := min(math.Exp2(p.Worth-baseWorth)/indexed(ageOf(at), 0), 0.9999)
	// A worth is a number of single precision as well: a whole number of times leaves nothing of its rounding.
	if times := math.Round(rank / (1 - rank) / word); times >= 1 {
		times = min(times, places)
		rank = times * word / (times*word + 1)
	}
	return float32(rank)
}

// Found is what a search finds, in order.
type Found struct {
	Hits []Place
	// Total is how many there are, at most Search.Count.
	Total int
}

// Find asks the index.
func (e *Engine) Find(ctx context.Context, search Search) (Found, error) {
	return e.find(ctx, search, []string{own, forwarded}, nil)
}

// FindOwn asks the index which of these messages it finds by their own text alone, without that of a message they
// forward, and where they stand then.
func (e *Engine) FindOwn(ctx context.Context, search Search, ids []uuid.UUID) (Found, error) {
	search.Behind, search.Size, search.Count = nil, len(ids), 0
	return e.find(ctx, search, []string{own}, ids)
}

// find asks for the newest at once. The most relevant come in two parts: those with whole words, and only where these do
// not fill the list, those with a part of one.
func (e *Engine) find(ctx context.Context, search Search, texts []string, among []uuid.UUID) (Found, error) {
	if !search.Ranked {
		return e.ask(ctx, search, matching{language: search.Language, texts: texts, words: true, parts: true}, among)
	}
	whole := search
	if search.Behind != nil {
		if search.Behind.Inside() {
			// Only their number is of interest any more.
			whole.Behind, whole.Size = nil, 0
		} else {
			whole.Behind = &Place{Worth: search.Behind.Worth - wholeWords, ID: search.Behind.ID}
		}
	}
	found, err := e.ask(ctx, whole, matching{language: search.Language, texts: texts, words: true}, among)
	if err != nil {
		return Found{}, err
	}
	for i := range found.Hits {
		found.Hits[i].Worth += wholeWords
	}
	rest := search
	rest.Size, rest.Count = search.Size-len(found.Hits), max(search.Count-found.Total, 0)
	if len(search.Query.parts()) == 0 || rest.Size == 0 && rest.Count == 0 {
		return found, nil
	}
	if search.Behind != nil && !search.Behind.Inside() {
		rest.Behind = nil
	}
	inside, err := e.ask(ctx, rest, matching{language: search.Language, texts: texts, parts: true}, among)
	if err != nil {
		return Found{}, err
	}
	return Found{Hits: append(found.Hits, inside.Hits...), Total: found.Total + inside.Total}, nil
}

func (e *Engine) ask(ctx context.Context, search Search, how matching, among []uuid.UUID) (Found, error) {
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
	if err := e.client.Do(ctx, http.MethodPost, e.alias()+"/_search", query, request(ctx, search, how, among), &answer); err != nil {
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
func request(ctx context.Context, search Search, how matching, among []uuid.UUID) object {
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
	body := object{"size": search.Size, "track_total_hits": false}
	if search.Count > 0 {
		body["track_total_hits"] = search.Count
	}
	if deadline, ok := ctx.Deadline(); ok {
		body["timeout"] = strconv.FormatInt(max(time.Until(deadline).Milliseconds(), 1), 10) + "ms"
	}
	if !search.Ranked {
		body["query"] = object{"bool": object{"filter": append(filters, how.query(search.Query))}}
	} else {
		ranked := object{"filter": filters, "must": []object{byAge(), how.query(search.Query)}}
		if !how.words {
			ranked["must_not"] = matching{language: how.language, texts: how.texts, words: true}.query(search.Query)
		}
		body["query"] = object{"bool": ranked}
	}
	if search.Size == 0 {
		return body
	}
	order := []object{{"place": "desc"}, {"rest": "desc"}}
	var behind []any
	if search.Behind != nil {
		place, rest := placeOf(search.Behind.ID)
		behind = []any{place, rest}
	}
	if search.Ranked {
		order = append([]object{{"_score": "desc"}}, order...)
		if search.Behind != nil {
			behind = append([]any{search.Behind.Worth}, behind...)
		}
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

// matching says where and how the operands of a query are searched for.
type matching struct {
	language string
	// texts are the texts of a message that count: its own, that of the one it forwards.
	texts []string
	// words finds whole words, parts what stands inside a word. With parts, whole words count as one wherever a query has
	// several operands: one of them may be found as a part and the others as words.
	words, parts bool
}

func (m matching) query(query Query) object {
	groups := make([]object, len(query.Groups))
	for i, group := range query.Groups {
		groups[i] = m.group(group)
	}
	return bestOf(groups)
}

// group finds the messages with every operand of a group. Several words are worth something by how close together they
// stand; where one of them is only a part of a word, by nothing but their age.
func (m matching) group(operands []Operand) object {
	var wanted []Operand
	excluded := []object{}
	for _, operand := range operands {
		if operand.Excluded {
			// Only the word itself: "-board" does not leave out "dashboard".
			whole := m
			whole.words, whole.parts = true, false
			excluded = append(excluded, whole.operand(operand))
			continue
		}
		wanted = append(wanted, operand)
	}
	must := make([]object, len(wanted))
	for i, operand := range wanted {
		must[i] = m.operand(operand)
	}
	if len(wanted) < 2 {
		return object{"bool": object{"must": must, "must_not": excluded}}
	}
	group := object{"filter": must, "must_not": excluded}
	if !m.parts {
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
			close = append(close, m.inOrder(text, words, distance))
		}
		group["should"] = bestOf(close)
	}
	return object{"bool": group}
}

// PartsByAge reports whether a ranked search puts the hits that have the last word of the query only as a part of another
// one in the order of their age alone (matching.group): where other words have to occur with it.
func (q Query) PartsByAge() bool {
	if q.Empty() {
		return false
	}
	wanted := 0
	for _, operand := range q.Groups[len(q.Groups)-1] {
		if !operand.Excluded {
			wanted++
		}
	}
	return wanted > 1
}

// operand finds the messages with one operand, in any of the texts.
func (m matching) operand(operand Operand) object {
	var ways []object
	for _, text := range m.texts {
		ways = append(ways, m.inOrder(text, operand.Words, 0))
		if part := operand.part(); m.parts && part != "" {
			ways = append(ways, phrase(text+partsSuffix, part, utf8.RuneCountInString(part)-minPart+1, 0))
		}
	}
	return bestOf(ways)
}

// inOrder finds words one after the other in a text, with as many as slop between them.
func (m matching) inOrder(text string, words []Word, slop int) object {
	written := placed(words)
	return phrase(text+"_"+m.language, written, len(strings.Fields(strings.ReplaceAll(written, gap, ""))), slop)
}

// phrase finds what the index makes of text: as many terms as number, one after the other. It asks for the worth of each
// and adds them up, so every one counts for its share.
func phrase(field, text string, number, slop int) object {
	return object{"match_phrase": object{field: object{"query": text, "slop": slop, "boost": 1 / float64(number)}}}
}

// bestOf finds what at least one of the queries finds, and what is worth most counts.
func bestOf(queries []object) object {
	if len(queries) == 1 {
		return queries[0]
	}
	return object{"dis_max": object{"queries": queries}}
}
