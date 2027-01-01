package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/linkpreview"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Keywords (docs/specification.md 3.14): a member hears of messages that say a word they listen for. Which text a
// message has for that, and what a word is, the web client reads the same way to highlight what matched
// (apps/web/src/lib/keywords.ts); testdata/keywords.json holds the cases both are tested with.

// Limits of keywords. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step.
const (
	MaxKeywordsPerMember = 20
	MinKeywordLength     = 2
	MaxKeywordLength     = 50
	MaxKeywordWords      = 3
)

// word is letters and digits with the marks that belong to them, so that an umlaut typed as two characters stays in its
// word. The underscore is none: it is markup as well.
var word = regexp.MustCompile(`[\p{L}\p{N}][\p{L}\p{N}\p{M}]*`)

// notWritten is what a text holds as IDs: mentions, channels and the emoji of the space. Nobody wrote the words in it.
var notWritten = regexp.MustCompile(anyToken.String() + "|" + customEmojiToken.String())

// wordsIn returns the words of a text in the form in which they are compared: composed, and without regard to case letter
// by letter, as the web client can do it as well. The Turkish "İ" is an "i" here, which folding alone keeps apart.
func wordsIn(text string) []string {
	words := word.FindAllString(norm.NFC.String(text), -1)
	for i, found := range words {
		words[i] = strings.ToLower(validate.Folded(found))
	}
	return words
}

// phrasesIn returns what a message says: every word and every row of up to MaxKeywordWords words within a paragraph,
// each once, in the order of the text and of those that begin with the same word the longest first. Never nil: it goes
// to queries as an array. formulas is whether the space has them: what stands in one is not said.
func phrasesIn(body string, formulas bool) []string {
	phrases, known := []string{}, map[string]bool{}
	for _, paragraph := range linkpreview.Text(notWritten.ReplaceAllString(body, linkpreview.Gap), formulas) {
		for _, run := range strings.Split(paragraph, linkpreview.Gap) {
			words := wordsIn(run)
			for i := range words {
				for n := min(MaxKeywordWords, len(words)-i); n > 0; n-- {
					phrase := strings.Join(words[i:i+n], " ")
					if !known[phrase] && utf8.RuneCountInString(phrase) <= MaxKeywordLength {
						known[phrase] = true
						phrases = append(phrases, phrase)
					}
				}
			}
		}
	}
	return phrases
}

// keywordList is a member's keywords: as they typed them and, at the same place, as messages are compared with them.
type keywordList struct {
	typed      []string
	normalized []string
}

// etag names the state of the list by what it holds. Whoever changes it replaces it whole, so a list that is the same
// again needs no other name.
func (l keywordList) etag() string {
	sum := sha256.Sum256([]byte(strings.Join(l.typed, "\n")))
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}

func (l keywordList) view() openapi.KeywordList {
	return openapi.KeywordList{Keywords: l.typed, Etag: l.etag()}
}

// keywordsFrom checks the list a member sends. Of entries that match the same it keeps the first.
func keywordsFrom(entries []string) (keywordList, error) {
	list := keywordList{typed: []string{}, normalized: []string{}}
	fields := &validate.Fields{}
	switch {
	case entries == nil:
		// Without the field, or with null, a request asks for nothing: only an empty list removes them all.
		return list, invalidField("keywords", apierror.FieldRequired)
	case len(entries) > MaxKeywordsPerMember:
		return list, invalidField("keywords", apierror.FieldTooLong)
	}
	for i, entry := range entries {
		field := fmt.Sprintf("keywords[%d]", i)
		own := &validate.Fields{}
		typed := own.Line(field, strings.Join(strings.Fields(entry), " "), MinKeywordLength, MaxKeywordLength)
		words := wordsIn(typed)
		normalized := strings.Join(words, " ")
		if own.Err() == nil {
			switch {
			case len(words) == 0 || len(words) > MaxKeywordWords:
				own.Add(field, apierror.FieldInvalid)
			case utf8.RuneCountInString(normalized) < MinKeywordLength:
				// "C++" would match every "c".
				own.Add(field, apierror.FieldTooShort)
			case utf8.RuneCountInString(normalized) > MaxKeywordLength:
				// Some letters are two characters once composed, and phrasesIn finds nothing longer.
				own.Add(field, apierror.FieldTooLong)
			}
		}
		if !fields.Within("", own) && !slices.Contains(list.normalized, normalized) {
			list.typed = append(list.typed, typed)
			list.normalized = append(list.normalized, normalized)
		}
	}
	return list, fields.Err()
}

func ownKeywords(ctx context.Context, scope *tenant.Scope) (keywordList, error) {
	list := keywordList{typed: []string{}, normalized: []string{}}
	rows, err := scope.Queries.ListKeywords(ctx, dbgen.ListKeywordsParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID})
	if err != nil {
		return list, fmt.Errorf("list keywords: %w", err)
	}
	for _, row := range rows {
		list.typed = append(list.typed, row.Keyword)
		list.normalized = append(list.normalized, row.Normalized)
	}
	return list, nil
}

// noLongerSaid returns which of the keywords that notified members of a message its text no longer says, as they typed
// them. The caller holds the message: no job adds to them meanwhile.
func noLongerSaid(ctx context.Context, scope *tenant.Scope, message dbgen.Message, phrases []string) ([]string, error) {
	typed, err := scope.Queries.ListKeywordsNotifiedAbout(ctx, dbgen.ListKeywordsNotifiedAboutParams{
		SpaceID: message.SpaceID, MessageID: message.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("list keywords that notified of a message: %w", err)
	}
	said := make(map[string]bool, len(phrases))
	for _, phrase := range phrases {
		said[phrase] = true
	}
	gone := []string{}
	for _, keyword := range typed {
		if !said[strings.Join(wordsIn(keyword), " ")] {
			gone = append(gone, keyword)
		}
	}
	return gone, nil
}

// OwnKeywords returns the acting member's keywords as they typed them, for the information an account is owed
// (docs/specification.md 4.3).
func OwnKeywords(ctx context.Context, scope *tenant.Scope) ([]string, error) {
	list, err := ownKeywords(ctx, scope)
	return list.typed, err
}

// GetKeywords returns the words the member listens for in a space. Nobody asks for those of others.
func (s *Service) GetKeywords(ctx context.Context, accountID, spaceID uuid.UUID) (openapi.KeywordList, error) {
	var result openapi.KeywordList
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list, err := ownKeywords(ctx, scope)
		result = list.view()
		return err
	})
	return result, err
}

// PutKeywords replaces the words the member listens for in a space. Messages from before stay as they are: what they
// notified about does not change, and nobody is notified about them anew.
func (s *Service) PutKeywords(ctx context.Context, accountID, spaceID uuid.UUID, ifMatch *string, body openapi.KeywordListUpdate) (openapi.KeywordList, error) {
	next, err := keywordsFrom(body.Keywords)
	if err != nil {
		return openapi.KeywordList{}, err
	}
	if ifMatch == nil || strings.TrimSpace(*ifMatch) == "" {
		return openapi.KeywordList{}, apierror.PreconditionRequired()
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := lockOwnMember(ctx, scope); err != nil {
			return err
		}
		before, err := ownKeywords(ctx, scope)
		if err != nil {
			return err
		}
		if strings.TrimSpace(*ifMatch) != before.etag() {
			return apierror.PreconditionFailed()
		}
		if slices.Equal(before.typed, next.typed) {
			return nil
		}
		if err := forgetKeywords(ctx, scope.Queries, spaceID, scope.Member.ID); err != nil {
			return err
		}
		err = scope.Queries.AddKeywords(ctx, dbgen.AddKeywordsParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, Normalized: next.normalized, Keywords: next.typed,
		})
		if err != nil {
			return fmt.Errorf("store keywords: %w", err)
		}
		// The event carries nothing, the browser loads the list (docs/specification.md 5.8).
		scope.Emit(events.ToMember(spaceID, scope.Member.ID), openapi.KeywordsChangedEvent{Type: openapi.KeywordsChanged, SpaceId: spaceID})
		return nil
	})
	if err != nil {
		return openapi.KeywordList{}, err
	}
	return next.view(), nil
}

// forgetKeywords removes the keywords of a member whose row the caller holds.
func forgetKeywords(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID) error {
	if err := queries.DeleteKeywordsOfMember(ctx, dbgen.DeleteKeywordsOfMemberParams{SpaceID: spaceID, MemberID: memberID}); err != nil {
		return fmt.Errorf("delete keywords of member: %w", err)
	}
	return nil
}
