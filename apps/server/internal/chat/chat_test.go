package chat

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// refusal returns how err refuses a request: the code, and for a field error "field: code" behind it.
func refusal(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		return ""
	}
	var apiErr *apierror.Error
	if !errors.As(err, &apiErr) {
		t.Fatalf("error = %v, want one the API can answer with", err)
	}
	found := string(apiErr.Code)
	for _, field := range apiErr.Fields {
		found += " " + field.Field + ": " + field.Code
	}
	return found
}

func TestChannelNames(t *testing.T) {
	cases := []struct {
		name, value, want, wantCode string
	}{
		{"plain", "general", "general", ""},
		{"digits and hyphens", "team-42", "team-42", ""},
		{"one character", "a", "a", ""},
		{"a digit alone", "7", "7", ""},
		{"hyphens around", "-a-", "-a-", ""},
		{"lowercase letters of other alphabets", "größe-éñ-привет", "größe-éñ-привет", ""},
		{"scripts without case", "日本語-한국어-عربي", "日本語-한국어-عربي", ""},
		{"digits of other scripts", "٣-३", "٣-३", ""},
		{"space around is dropped", "  general\t", "general", ""},
		{"as long as allowed", strings.Repeat("ä", 80), strings.Repeat("ä", 80), ""},
		{"one too long", strings.Repeat("a", 81), strings.Repeat("a", 81), "too_long"},
		{"empty", "", "", "required"},
		{"only space", " \n ", "", "required"},
		{"only hyphens", "---", "---", "invalid"},
		// Nothing is rewritten: what is stored is what was sent, or nothing.
		{"upper case", "General", "General", "invalid"},
		{"upper case of another alphabet", "Привет", "Привет", "invalid"},
		{"title case", "ǅ", "ǅ", "invalid"},
		{"space inside", "two words", "two words", "invalid"},
		{"underscore", "a_b", "a_b", "invalid"},
		{"dot", "a.b", "a.b", "invalid"},
		{"hash", "#general", "#general", "invalid"},
		{"slash", "a/b", "a/b", "invalid"},
		{"emoji", "party-🎉", "party-🎉", "invalid"},
		{"line break inside", "a\nb", "a\nb", "invalid"},
		{"control character", "a\x00b", "a\x00b", "invalid"},
		{"broken encoding", "a\xff", "a\xff", "invalid"},
		// Two names must not look alike and differ: marks nobody sees and marks that sit on a letter are out.
		{"zero-width space", "a\u200bb", "a\u200bb", "invalid"},
		{"zero-width joiner", "a\u200db", "a\u200db", "invalid"},
		{"combining mark", "ä", "ä", "invalid"},
		{"other dashes", "a–b", "a–b", "invalid"},
		{"letter-like symbols", "ⓐ", "ⓐ", "invalid"},
		{"roman numeral", "ⅳ", "ⅳ", "invalid"},
		{"fraction", "½", "½", "invalid"},
		{"a character nobody assigned", "a͸", "a͸", "invalid"},
		{"private use", "a", "a", "invalid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fields := &validate.Fields{}
			if got := checkChannelName(fields, "name", tc.value); got != tc.want {
				t.Errorf("value = %q, want %q", got, tc.want)
			}
			want := ""
			if tc.wantCode != "" {
				want = "invalid_request name: " + tc.wantCode
			}
			if got := refusal(t, fields.Err()); got != want {
				t.Errorf("refusal = %q, want %q", got, want)
			}
		})
	}
}

func TestTheMainChannelIsNamedInTheLanguageOfTheSpace(t *testing.T) {
	for language, want := range map[string]string{"de": "allgemein", "en": "general", "fr": "général", "": "general", "tlh": "general", "DE": "general"} {
		if got := mainChannelName(language); got != want {
			t.Errorf("mainChannelName(%q) = %q, want %q", language, got, want)
		}
	}
	for _, language := range locale.Languages {
		if got := mainChannelName(language); !validChannelName(got) {
			t.Errorf("%q, the name in %q, is none a channel may have", got, language)
		}
	}
}

func TestTheSamePeopleAreTheSameDirectConversation(t *testing.T) {
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	key := directKey([]uuid.UUID{a, b, c})
	if len(key) != 64 || strings.Trim(key, "0123456789abcdef") != "" {
		t.Errorf("key = %q, want 64 hex digits", key)
	}
	for name, members := range map[string][]uuid.UUID{
		"another order":     {c, a, b},
		"yet another order": {b, c, a},
	} {
		if got := directKey(members); got != key {
			t.Errorf("%s: key = %q, want %q", name, got, key)
		}
	}
	for name, members := range map[string][]uuid.UUID{
		"two of the three":  {a, b},
		"one more":          {a, b, c, uuid.New()},
		"one of them other": {a, b, uuid.New()},
		"nobody":            {},
	} {
		if got := directKey(members); got == key {
			t.Errorf("%s: the key is the one of the three", name)
		}
	}
	// The order of the caller stays as it was.
	members := []uuid.UUID{c, b, a}
	directKey(members)
	if !slices.Equal(members, []uuid.UUID{c, b, a}) {
		t.Error("directKey sorted the list of its caller")
	}
}

func TestUnreadIsWhatWasSaidSinceTheMemberRead(t *testing.T) {
	for _, tc := range []struct{ lastSeq, lastReadSeq, want int64 }{
		{0, 0, 0}, {5, 0, 5}, {5, 3, 2}, {5, 5, 0},
		// A read state beyond the end, should one ever be stored, is no negative count.
		{5, 9, 0},
	} {
		if got := unread(tc.lastSeq, tc.lastReadSeq); got != tc.want {
			t.Errorf("unread(%d, %d) = %d, want %d", tc.lastSeq, tc.lastReadSeq, got, tc.want)
		}
	}
}

func ptr[T any](value T) *T { return &value }

func TestWhatARequestAsksOfAChannel(t *testing.T) {
	cases := []struct {
		name string
		body openapi.ConversationUpdate
		want string
	}{
		{"nothing", openapi.ConversationUpdate{}, ""},
		{"everything a channel can become", openapi.ConversationUpdate{
			Name: ptr("town"), Topic: ptr("Daily"), Description: ptr("What\nhappens"), Archived: ptr(false),
			Default: ptr(true), Main: ptr(true), AddExistingMembers: ptr(true),
		}, ""},
		{"close off", openapi.ConversationUpdate{Private: ptr(true)}, ""},
		{"empty topic and description", openapi.ConversationUpdate{Topic: ptr(""), Description: ptr("")}, ""},
		{"undo the default", openapi.ConversationUpdate{Default: ptr(false)}, ""},
		{"default without adding anybody", openapi.ConversationUpdate{Default: ptr(true), AddExistingMembers: ptr(false)}, ""},
		// A private channel never becomes public, and the main channel loses its rank only to another one.
		{"open up", openapi.ConversationUpdate{Private: ptr(false)}, "invalid_request private: invalid"},
		{"take the rank", openapi.ConversationUpdate{Main: ptr(false)}, "invalid_request main: invalid"},
		{"main without default", openapi.ConversationUpdate{Main: ptr(true), Default: ptr(false)}, "invalid_request default: invalid"},
		{"add everybody to no default channel", openapi.ConversationUpdate{AddExistingMembers: ptr(true)}, "invalid_request addExistingMembers: not_allowed"},
		{"add everybody while undoing the default", openapi.ConversationUpdate{Default: ptr(false), AddExistingMembers: ptr(true)}, "invalid_request addExistingMembers: not_allowed"},
		{"add nobody to no default channel", openapi.ConversationUpdate{AddExistingMembers: ptr(false)}, "invalid_request addExistingMembers: not_allowed"},
		{"a name in capitals", openapi.ConversationUpdate{Name: ptr("Town")}, "invalid_request name: invalid"},
		{"an empty name", openapi.ConversationUpdate{Name: ptr(" ")}, "invalid_request name: required"},
		{"a topic of two lines", openapi.ConversationUpdate{Topic: ptr("a\nb")}, "invalid_request topic: invalid"},
		{"a topic too long", openapi.ConversationUpdate{Topic: ptr(strings.Repeat("x", 251))}, "invalid_request topic: too_long"},
		{"a description too long", openapi.ConversationUpdate{Description: ptr(strings.Repeat("x", 1001))}, "invalid_request description: too_long"},
		{"everything wrong at once", openapi.ConversationUpdate{Name: ptr("A"), Private: ptr(false), Main: ptr(false)},
			"invalid_request name: invalid private: invalid main: invalid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := readChannelUpdate(tc.body)
			if got := refusal(t, err); got != tc.want {
				t.Errorf("refusal = %q, want %q", got, tc.want)
			}
		})
	}

	update, err := readChannelUpdate(openapi.ConversationUpdate{Name: ptr("  town "), Topic: ptr(" Daily "), Description: ptr("a\r\nb\n")})
	if err != nil {
		t.Fatal(err)
	}
	if *update.name != "town" || *update.topic != "Daily" || *update.description != "a\nb" {
		t.Errorf("update = %q, %q, %q; want the values the way they are stored", *update.name, *update.topic, *update.description)
	}
}

// The steps of a change follow one another the way somebody would take them by hand, so that a request
// may bring a channel back and change it, or give up a rank and archive it.
func TestTheNextStateOfAChannel(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	before := now.Add(-time.Hour)
	service := &Service{now: func() time.Time { return now }}
	channel := func(change func(*dbgen.Conversation)) dbgen.Conversation {
		conversation := dbgen.Conversation{Kind: kindPublic, Name: ptr("town"), Topic: "Old", Description: "Older"}
		if change != nil {
			change(&conversation)
		}
		return conversation
	}
	public := channel(nil)
	private := channel(func(c *dbgen.Conversation) { c.Kind = kindPrivate })
	standard := channel(func(c *dbgen.Conversation) { c.IsDefault = true })
	main := channel(func(c *dbgen.Conversation) { c.IsDefault, c.IsMain = true, true })
	archived := channel(func(c *dbgen.Conversation) { c.ArchivedAt = &before })
	archivedPrivate := channel(func(c *dbgen.Conversation) { c.Kind, c.ArchivedAt = kindPrivate, &before })

	cases := []struct {
		name    string
		from    dbgen.Conversation
		update  channelUpdate
		refused string
		changed []string
	}{
		{"nothing asked", public, channelUpdate{}, "", nil},
		{"name, topic and description", public, channelUpdate{name: ptr("village"), topic: ptr("New"), description: ptr("Newer")}, "", []string{"name", "topic", "description"}},
		{"the values there are", public, channelUpdate{name: ptr("town"), topic: ptr("Old"), description: ptr("Older")}, "", nil},
		{"archive", public, channelUpdate{archived: ptr(true)}, "", []string{"archived"}},
		{"archive a private channel", private, channelUpdate{archived: ptr(true)}, "", []string{"archived"}},
		{"bring back what is in use", public, channelUpdate{archived: ptr(false)}, "", nil},
		{"close off", public, channelUpdate{private: true}, "", []string{"private"}},
		{"close off what is closed off", private, channelUpdate{private: true}, "", nil},
		{"make default", public, channelUpdate{standard: ptr(true)}, "", []string{"default"}},
		{"make default what is default", standard, channelUpdate{standard: ptr(true)}, "", nil},
		{"undo the default", standard, channelUpdate{standard: ptr(false)}, "", []string{"default"}},
		{"undo a default that is none", public, channelUpdate{standard: ptr(false)}, "", nil},
		{"make main", public, channelUpdate{main: true}, "", []string{"default", "main"}},
		{"make a default channel main", standard, channelUpdate{main: true}, "", []string{"main"}},
		{"make main what is main", main, channelUpdate{main: true, standard: ptr(true)}, "", nil},

		// A default channel stays public and in use; the main channel stays a default channel.
		{"archive a default channel", standard, channelUpdate{archived: ptr(true)}, "default_channel", nil},
		{"close off a default channel", standard, channelUpdate{private: true}, "default_channel", nil},
		{"archive the main channel", main, channelUpdate{archived: ptr(true)}, "default_channel", nil},
		{"close off the main channel", main, channelUpdate{private: true}, "default_channel", nil},
		{"undo the default of the main channel", main, channelUpdate{standard: ptr(false)}, "main_channel", nil},
		{"make main and close off", public, channelUpdate{main: true, private: true}, "default_channel", nil},
		{"make default and archive", public, channelUpdate{standard: ptr(true), archived: ptr(true)}, "default_channel", nil},
		// Giving up the place among the default channels and going can be one request.
		{"undo the default and archive", standard, channelUpdate{standard: ptr(false), archived: ptr(true)}, "", []string{"archived", "default"}},
		{"undo the default and close off", standard, channelUpdate{standard: ptr(false), private: true}, "", []string{"private", "default"}},
		// A private channel is none everybody belongs to.
		{"make a private channel default", private, channelUpdate{standard: ptr(true)}, "invalid_request default: not_allowed", nil},
		{"make a private channel main", private, channelUpdate{main: true}, "invalid_request main: not_allowed", nil},
		{"undo the default of a private channel", private, channelUpdate{standard: ptr(false)}, "", nil},

		// An archived channel is frozen: it takes being archived, and being brought back.
		{"archive what is archived", archived, channelUpdate{archived: ptr(true)}, "", nil},
		{"ask nothing of an archived channel", archived, channelUpdate{}, "", nil},
		{"rename an archived channel", archived, channelUpdate{name: ptr("village")}, "conversation_archived", nil},
		{"the name an archived channel has", archived, channelUpdate{name: ptr("town")}, "conversation_archived", nil},
		{"set the topic of an archived channel", archived, channelUpdate{topic: ptr("New")}, "conversation_archived", nil},
		{"describe an archived channel", archived, channelUpdate{description: ptr("Newer")}, "conversation_archived", nil},
		{"close off an archived channel", archived, channelUpdate{private: true}, "conversation_archived", nil},
		{"make an archived channel default", archived, channelUpdate{standard: ptr(true)}, "conversation_archived", nil},
		{"undo the default of an archived channel", archived, channelUpdate{standard: ptr(false)}, "conversation_archived", nil},
		{"make an archived channel main", archived, channelUpdate{main: true}, "conversation_archived", nil},
		{"archive and rename an archived channel", archived, channelUpdate{archived: ptr(true), name: ptr("village")}, "conversation_archived", nil},
		{"bring back", archived, channelUpdate{archived: ptr(false)}, "", []string{"archived"}},
		{"bring back and change", archived, channelUpdate{archived: ptr(false), topic: ptr("New"), standard: ptr(true)}, "", []string{"topic", "archived", "default"}},
		{"bring back and make main", archived, channelUpdate{archived: ptr(false), main: true}, "", []string{"archived", "default", "main"}},
		{"bring back a private channel as default", archivedPrivate, channelUpdate{archived: ptr(false), standard: ptr(true)}, "invalid_request default: not_allowed", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			from := tc.from
			got, err := service.next(from, tc.update)
			if refused := refusal(t, err); refused != tc.refused {
				t.Fatalf("refusal = %q, want %q", refused, tc.refused)
			}
			if err != nil {
				return
			}
			if changed := changedChannelFields(tc.from, got); !slices.Equal(changed, tc.changed) {
				t.Errorf("changed = %v, want %v", changed, tc.changed)
			}
			if got.ArchivedAt != nil && tc.from.ArchivedAt == nil && !got.ArchivedAt.Equal(now) {
				t.Errorf("archived at %v, want the time of the request", got.ArchivedAt)
			}
			if got.ArchivedAt != nil && tc.from.ArchivedAt != nil && !got.ArchivedAt.Equal(before) {
				t.Errorf("archived at %v, want the time it was archived first", got.ArchivedAt)
			}
			if got.IsMain && (!got.IsDefault || got.Kind != kindPublic || got.ArchivedAt != nil) {
				t.Errorf("a main channel that is no default channel, not public or archived: %+v", got)
			}
			if got.IsDefault && (got.Kind != kindPublic || got.ArchivedAt != nil) {
				t.Errorf("a default channel that is not public or archived: %+v", got)
			}
		})
	}
}

func TestMentionsAreReadFromTheText(t *testing.T) {
	ada, bob := uuid.MustParse("0193a7c0-0000-7000-8000-000000000001"), uuid.MustParse("0193a7c0-0000-7000-8000-000000000002")
	at := func(id uuid.UUID) string { return "<@" + id.String() + ">" }
	cases := []struct {
		name, body string
		members    []uuid.UUID
		everyone   bool
	}{
		{"nothing", "hello @ada, see #general", nil, false},
		{"one member", "hello " + at(ada), []uuid.UUID{ada}, false},
		{"each once, in the order they appear", at(bob) + at(ada) + " and " + at(bob), []uuid.UUID{bob, ada}, false},
		{"the channel", "lunch <@channel>", nil, true},
		{"who is here", "<@here> anyone?", nil, true},
		{"both", at(ada) + " <@channel>", []uuid.UUID{ada}, true},
		{"a channel is no mention", "see <#" + ada.String() + ">", nil, false},
		{"upper case is no id the client writes", "<@" + strings.ToUpper(ada.String()) + ">", nil, false},
		{"not quite an id", "<@0193a7c0-0000-7000-8000-00000000000>", nil, false},
		{"other words", "<@everyone> <@Channel> <@ here>", nil, false},
		{"without brackets", "@channel @here", nil, false},
		// The server does not read Markdown: a mention in code is one.
		{"inside code", "`" + at(ada) + "`", []uuid.UUID{ada}, false},
		{"a group is no member", "<@&" + ada.String() + ">", nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := mentionsIn(tc.body)
			if !slices.Equal(got.members, tc.members) || got.everyone != tc.everyone {
				t.Errorf("mentionsIn(%q) = %v, everyone %t; want %v, %t", tc.body, got.members, got.everyone, tc.members, tc.everyone)
			}
		})
	}
}

func TestGroupMentionsAreReadFromTheText(t *testing.T) {
	design, ops := uuid.MustParse("0193a7c0-0000-7000-8000-00000000000a"), uuid.MustParse("0193a7c0-0000-7000-8000-00000000000b")
	of := func(id uuid.UUID) string { return "<@&" + id.String() + ">" }
	cases := []struct {
		name, body string
		groups     []uuid.UUID
		named      bool
	}{
		{"nothing", "hello @design", nil, false},
		{"one group", "hello " + of(design), []uuid.UUID{design}, true},
		{"each once, in the order they appear", of(ops) + of(design) + of(ops), []uuid.UUID{ops, design}, true},
		{"a member is no group", "<@" + design.String() + ">", nil, true},
		{"everybody names nobody", "<@channel>", nil, false},
		{"upper case is no id the client writes", "<@&" + strings.ToUpper(design.String()) + ">", nil, false},
		{"not quite an id", "<@&0193a7c0-0000-7000-8000-00000000000>", nil, false},
		{"inside code", "`" + of(design) + "`", []uuid.UUID{design}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := mentionsIn(tc.body)
			if !slices.Equal(got.groups, tc.groups) || got.named() != tc.named {
				t.Errorf("mentionsIn(%q) = groups %v, named %t; want %v, %t", tc.body, got.groups, got.named(), tc.groups, tc.named)
			}
		})
	}
}

// Tokens finds every kind of token mentionsIn and the clients read, and nothing else: whoever breaks the tokens of
// a text of others breaks all of them.
func TestTokensFindsEveryKindOfToken(t *testing.T) {
	id := "0190aaaa-0000-7000-8000-000000000001"
	body := "a <@" + id + "> b <@channel> c <@here> d <@&" + id + "> e <#" + id + "> f <@nobody> <@" + id[:8] + "> < @here>"
	var found []string
	for _, at := range Tokens(body) {
		found = append(found, body[at[0]:at[1]])
	}
	want := []string{"<@" + id + ">", "<@channel>", "<@here>", "<@&" + id + ">", "<#" + id + ">"}
	if !slices.Equal(found, want) {
		t.Errorf("tokens = %q, want %q", found, want)
	}
	// Every token a text mentions somebody with is among them.
	for _, token := range want[:4] {
		named := mentionsIn(token)
		if !named.everyone && len(named.members) == 0 && len(named.groups) == 0 {
			t.Errorf("%q mentions nobody, and Tokens finds it", token)
		}
		broken := token[:1] + `\` + token[1:]
		if named := mentionsIn(broken); named.everyone || len(named.members) > 0 || len(named.groups) > 0 || len(Tokens(broken)) > 0 {
			t.Errorf("%q, broken behind its first character, still mentions somebody", token)
		}
	}
}

func TestAThreadIsReadUpToWhereItsFollowerIs(t *testing.T) {
	root := openapi.Message{Id: uuid.New()}
	if got := threadView(root, dbgen.Message{LastReplySeq: 5}, nil, nil); got.Following || got.LastReadSeq != 0 || got.UnreadCount != 0 || got.Root.Id != root.Id {
		t.Errorf("a thread nobody follows = %+v", got)
	}
	read := int64(3)
	if got := threadView(root, dbgen.Message{LastReplySeq: 5}, &read, nil); !got.Following || got.LastReadSeq != 3 || got.UnreadCount != 2 || got.NoticeSeq != nil {
		t.Errorf("a thread read up to 3 of 5 = %+v", got)
	}
	// Only who does not follow has notices: a follower's read state says it all.
	notice := int64(4)
	if got := threadView(root, dbgen.Message{LastReplySeq: 5}, nil, &notice); got.Following || got.NoticeSeq == nil || *got.NoticeSeq != 4 {
		t.Errorf("a thread that notified somebody who does not follow it = %+v", got)
	}
	if got := threadView(root, dbgen.Message{LastReplySeq: 5}, &read, &notice); got.NoticeSeq != nil {
		t.Errorf("a follower got a notice: %+v", got)
	}
}

func TestThePictureOfAPreviewIsNamedByItsRandomName(t *testing.T) {
	for key, want := range map[string]string{
		"spaces/0190b7f6-0000-7000-8000-000000000001/previews/0123456789abcdef0123456789abcdef-preview.jpg": "0123456789abcdef0123456789abcdef",
		"spaces/0190b7f6-0000-7000-8000-000000000001/previews/fedcba9876543210fedcba9876543210-preview.png": "fedcba9876543210fedcba9876543210",
	} {
		if got := imageVersion(key); got != want {
			t.Errorf("%s: %q, want %q", key, got, want)
		}
	}
}
