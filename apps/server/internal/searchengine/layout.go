package searchengine

import (
	"encoding/binary"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Layout is the number of what the index looks like: its fields, how they are read, and what a document holds. Whoever
// changes one of them counts it up. The next look at the index then has a new one built, and until that is complete
// PostgreSQL answers (docs/specification.md 5.11).
const Layout = 1

const (
	// shards is how many parts the index has. Everything of a space lies in one of them, so several spaces share the
	// work of several nodes; on a single node they cost next to nothing.
	shards = 3
	// refreshWhileBuilding and refreshInterval are how soon what is written is found. Nobody asks an index that is being built.
	refreshWhileBuilding = "30s"
	refreshInterval      = "1s"
	// tombstones is how long the index remembers the version of a removed document, so that an action from before the
	// deletion that arrives after it does not bring the text back. It has to outlast the time between reading a message
	// and writing it (writeTimeout in internal/chat, and bulkTimeout for every request before).
	tombstones = "5m"
)

type object = map[string]any

// definition is the index as it is created.
func definition(index string) object {
	keyword := object{"type": "keyword", "doc_values": false}
	flag := object{"type": "boolean", "doc_values": false}
	number := object{"type": "long"}
	// Neither the length of a text nor how often a word occurs elsewhere says anything here: only the text itself counts
	// (the similarity below).
	text := func(analyzer string) object {
		return object{"type": "text", "analyzer": analyzer, "norms": false, "similarity": "occurrences"}
	}
	return object{
		"aliases": object{writeAlias(index): object{}},
		"settings": object{
			"index": object{
				"number_of_shards": shards,
				// A copy where there is a second node to hold it.
				"auto_expand_replicas": "0-1",
				"refresh_interval":     refreshWhileBuilding,
				"gc_deletes":           tombstones,
				// The latest messages come first in the index itself: a search in the order of time ends as soon as its page
				// is full.
				"sort": object{"field": []string{"place", "rest"}, "order": []string{"desc", "desc"}},
				// A removed document stays in its segment until that is written anew. Every hour those with one are
				// (Engine.Expunge), however few there are in it.
				"merge": object{"policy": object{"expunge_deletes_allowed": 0}},
			},
			"analysis": object{
				"analyzer": object{
					"words": object{"type": "custom", "tokenizer": "words", "filter": []string{"gaps"}},
					"parts": object{"type": "custom", "tokenizer": "parts"},
				},
				"tokenizer": object{
					// The words come from PostgreSQL, ready to be compared; the longest it knows has 2046 bytes.
					"words": object{"type": "whitespace", "max_token_length": 2048},
					// Every run of three characters. Three in a row are found by the places of their runs, so whatever has
					// three characters is found exactly.
					"parts": object{"type": "ngram", "min_gram": MinPart, "max_gram": MinPart},
				},
				"filter": object{
					// The gap itself is no word, but what follows keeps its place behind it.
					"gaps": object{"type": "stop", "stopwords": []string{gap}},
				},
			},
			"similarity": object{
				// How often a word occurs in the message, and nothing about any other message: what others wrote, in
				// conversations somebody may not read, would show in the order otherwise.
				"occurrences": object{"type": "scripted", "script": object{"source": "return query.boost * doc.freq;"}},
			},
		},
		"mappings": object{
			"dynamic": "strict",
			// Only IDs come back; the messages are read from PostgreSQL.
			"_source": object{"enabled": false},
			"_meta":   object{metaLooks: 0},
			"properties": object{
				fieldSpace: keyword, fieldConversation: keyword, fieldAuthor: keyword,
				// The ID as two numbers that sort as it does.
				"place": number, "rest": object{"type": "long", "index": false},
				fieldAt:   number,
				fieldFile: flag, fieldLink: flag, fieldThread: flag,
				own + "_de": text("words"), own + "_en": text("words"), own + partsSuffix: partsField(text("parts")),
				forwarded + "_de": text("words"), forwarded + "_en": text("words"), forwarded + partsSuffix: partsField(text("parts")),
			},
		},
	}
}

// partsField keeps the end of one run of characters apart from the start of the next: "ab cd" does not hold "bcd".
func partsField(field object) object {
	field["position_increment_gap"] = 1
	return field
}

// The fields of a document. The text of a message and that of the one it forwards stand apart: once the original is
// gone, only its own counts (docs/specification.md 3.32).
const (
	fieldSpace        = "space"
	fieldConversation = "conversation"
	fieldAuthor       = "author"
	fieldAt           = "at"
	fieldFile         = "file"
	fieldLink         = "link"
	fieldThread       = "thread"

	own         = "own"
	forwarded   = "forwarded"
	partsSuffix = "_parts"
)

// Text is a text for the index: as it is written, and as the words PostgreSQL finds in it in each language, the way it
// writes a tsvector.
type Text struct {
	Written string
	German  string
	English string
}

// Document is what the index holds of a message.
type Document struct {
	ID           uuid.UUID
	Space        uuid.UUID
	Conversation uuid.UUID
	Author       uuid.UUID
	At           time.Time
	// Revision is that of the message: a document of an earlier one changes nothing (docs/specification.md 5.11).
	Revision  int32
	HasFile   bool
	HasLink   bool
	InThread  bool
	Own       Text
	Forwarded Text
}

func (d Document) fields() object {
	place, rest := placeOf(d.ID)
	fields := object{
		fieldSpace: d.Space, fieldConversation: d.Conversation, fieldAuthor: d.Author,
		"place": place, "rest": rest, fieldAt: d.At.UnixMicro(),
		fieldFile: d.HasFile, fieldLink: d.HasLink, fieldThread: d.InThread,
	}
	for name, text := range map[string]Text{own: d.Own, forwarded: d.Forwarded} {
		for suffix, words := range map[string]string{"_de": text.German, "_en": text.English} {
			if words != "" {
				fields[name+suffix] = placed(wordsOf(words))
			}
		}
		if parts := runsOf(text.Written); len(parts) > 0 {
			fields[name+partsSuffix] = parts
		}
	}
	return fields
}

// runsOf returns the runs of characters between the spaces of a text that are long enough to hold a part.
func runsOf(text string) []string {
	var runs []string
	for run := range strings.FieldsFuncSeq(text, unicode.IsSpace) {
		if run = Fold(run); utf8.RuneCountInString(run) >= MinPart {
			runs = append(runs, run)
		}
	}
	return runs
}

// placeOf writes an ID as two numbers that sort as it does, also as numbers with a sign.
func placeOf(id uuid.UUID) (int64, int64) {
	const sign = 1 << 63
	return int64(binary.BigEndian.Uint64(id[:8]) ^ sign), int64(binary.BigEndian.Uint64(id[8:]) ^ sign)
}
