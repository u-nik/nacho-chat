package chat

import (
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Everybody locks messages in the order of their IDs, and a deletion locks the original before its copies: a pod whose
// clock is behind must not turn that around.
func TestAForwardingMessageStandsBehindTheOriginal(t *testing.T) {
	original := uuid.MustParse("019a0000-ffff-7fff-bfff-ffffffffffff")
	later := uuid.MustParse("019a0001-0000-7000-8000-000000000001")
	if got := idAfter(later, original); got != later {
		t.Errorf("an ID behind the original became %s", got)
	}
	for _, earlier := range []uuid.UUID{uuid.MustParse("01990000-0000-7abc-8def-0123456789ab"), original} {
		got := idAfter(earlier, original)
		if slices.Compare(got[:], original[:]) <= 0 {
			t.Errorf("%s stands before the original", got)
		}
		if got.Version() != 7 || got.Variant() != uuid.RFC4122 || !slices.Equal(got[6:], earlier[6:]) {
			t.Errorf("%s of %s: want the version and the random part kept", got, earlier)
		}
		if at := time.Unix(got.Time().UnixTime()); at.Sub(time.Unix(original.Time().UnixTime())) > time.Second {
			t.Errorf("%s lies at %s, far behind the original", got, at)
		}
	}
}

func TestWhatAMessageSaysOnOneLine(t *testing.T) {
	file := openapi.File{Id: uuid.New(), Name: "plan.pdf"}
	bob := openapi.MemberRef{Id: uuid.New(), Name: "Bob"}
	forwarded := openapi.ForwardedMessage{
		Kind: openapi.Action, Body: "asks", Mentions: []openapi.MemberRef{bob}, CustomEmoji: []openapi.CustomEmojiRef{}, Attachments: []openapi.File{file},
	}
	if got := said(openapi.Message{Kind: openapi.Text, Body: "look", Forwarded: &forwarded}); got.Body != "look" || got.Kind != openapi.Text || len(got.Attachments) != 0 {
		t.Errorf("with a comment the message says %+v", got)
	}
	if got := said(openapi.Message{Kind: openapi.Text, Forwarded: &forwarded}); got.Body != "asks" || got.Kind != openapi.Action || len(got.Attachments) != 1 || len(got.Mentions) != 1 {
		t.Errorf("without a comment the message says %+v", got)
	}
	if got := said(openapi.Message{Kind: openapi.Text, Attachments: []openapi.File{file}}); got.Body != "" || len(got.Attachments) != 1 {
		t.Errorf("a message that forwards nothing says %+v", got)
	}
}

func TestTheNotificationAboutAForwardedMessage(t *testing.T) {
	bob := openapi.MemberRef{Id: uuid.New(), Name: "Bob"}
	block := func(change func(*openapi.ForwardedMessage)) openapi.Message {
		forwarded := openapi.ForwardedMessage{
			Kind: openapi.Text, AuthorName: "Ada", Body: "ask <@" + bob.Id.String() + ">", Mentions: []openapi.MemberRef{bob}, CustomEmoji: []openapi.CustomEmojiRef{},
		}
		if change != nil {
			change(&forwarded)
		}
		return openapi.Message{Kind: openapi.Text, Author: openapi.MemberRef{Name: "Cy"}, Forwarded: &forwarded}
	}
	commented := block(nil)
	commented.Body = "see below"
	for _, c := range []struct {
		name, language, want string
		message              openapi.Message
	}{
		{"with a comment", "en", "see below", commented},
		{"without one", "en", "Forwarded from Ada: ask @Bob", block(nil)},
		{"in German", "de", "Weitergeleitet von Ada: ask @Bob", block(nil)},
		{"by an account that is deleted", "de", "Weitergeleitet: ask @Bob", block(func(f *openapi.ForwardedMessage) { f.AuthorName = "" })},
		{"whose original is deleted", "en", "Forwarded from Ada", block(func(f *openapi.ForwardedMessage) { f.Body = "" })},
		{"with files alone", "en", "Forwarded from Ada: File: plan.pdf", block(func(f *openapi.ForwardedMessage) {
			f.Body, f.Attachments = "", []openapi.File{{Name: "plan.pdf"}}
		})},
	} {
		if got := notificationBody(c.language, c.message, nil, true); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	long := notificationBody("en", block(func(f *openapi.ForwardedMessage) { f.Body = strings.Repeat("ä", 2*maxNotificationBody) }), nil, true)
	if runes := []rune(long); len(runes) != maxNotificationBody || runes[len(runes)-1] != '…' {
		t.Errorf("a long text is cut to %d characters", len([]rune(long)))
	}
}

// The previews of a message are those of its own links first; what it forwards adds the rest.
func TestTheLinksOfAForwardedMessage(t *testing.T) {
	s, scope := &Service{public: urls.New(&url.URL{Scheme: "https", Host: "nacho.example"})}, &tenant.Scope{}
	got, own := s.linksOf(scope, "see https://a.example/1", "https://a.example/1 and https://b.example/2")
	if !slices.Equal(got, []string{"https://a.example/1", "https://b.example/2"}) || own != 1 {
		t.Errorf("links = %v, %d of them its own", got, own)
	}
	many := "https://a.example/1 https://a.example/2 https://a.example/3 https://a.example/4 https://a.example/5 https://a.example/6"
	if got, _ := s.linksOf(scope, "https://b.example/1", many); len(got) != MaxPreviewsPerMessage || got[0] != "https://b.example/1" {
		t.Errorf("links = %v, want %d with the comment's first", got, MaxPreviewsPerMessage)
	}
	if got, _ := s.linksOf(scope, "no link", ""); len(got) != 0 {
		t.Errorf("links = %v", got)
	}
}
