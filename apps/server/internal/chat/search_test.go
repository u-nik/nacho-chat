package chat

import (
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
)

// The place of a ranked list names the newest message that was ranked, and the search looks for what comes before an ID:
// the next one behind it.
func TestTheIDBehindAnotherOne(t *testing.T) {
	for id, want := range map[string]string{
		"0198c0de-0000-7000-8000-000000000001": "0198c0de-0000-7000-8000-000000000002",
		"0198c0de-0000-7000-8000-0000000000ff": "0198c0de-0000-7000-8000-000000000100",
		"0198c0de-0000-7000-8000-ffffffffffff": "0198c0de-0000-7000-8001-000000000000",
	} {
		if got := following(uuid.MustParse(id)); got != uuid.MustParse(want) {
			t.Errorf("behind %s comes %s, want %s", id, got, want)
		}
	}
}

// PostgreSQL gives the words of a text in the order of the alphabet, each with all of its places; the index needs them in
// that of the text.
func TestTheWordsOfATextComeInTheirOrder(t *testing.T) {
	t.Parallel()
	at := func(places ...uint16) (positions []pgtype.TSVectorPosition) {
		for _, place := range places {
			positions = append(positions, pgtype.TSVectorPosition{Position: place, Weight: pgtype.TSVectorWeightD})
		}
		return positions
	}
	vector := pgtype.TSVector{Valid: true, Lexemes: []pgtype.TSVectorLexeme{{Word: "board", Positions: at(2, 5)}, {Word: "meet", Positions: at(3)}, {Word: "the", Positions: at(1)}}}
	want := []searchengine.Word{{Text: "the", Place: 1}, {Text: "board", Place: 2}, {Text: "meet", Place: 3}, {Text: "board", Place: 5}}
	if got := wordsOf(vector); !slices.Equal(got, want) {
		t.Errorf("the words are %v, want %v", got, want)
	}
	if got := wordsOf(pgtype.TSVector{Valid: true}); len(got) != 0 {
		t.Errorf("an empty text has the words %v", got)
	}
}
