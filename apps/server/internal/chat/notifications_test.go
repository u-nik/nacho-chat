package chat

import (
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

func TestTheDefaultLevelDependsOnTheKindOfConversation(t *testing.T) {
	for kind, want := range map[openapi.ConversationKind]openapi.NotificationLevel{
		openapi.Public: openapi.Mentions, openapi.Private: openapi.Mentions,
		openapi.Dm: openapi.All, openapi.GroupDm: openapi.All,
	} {
		if got := DefaultNotificationLevel(kind); got != want {
			t.Errorf("a conversation of the kind %q starts at %q, want %q", kind, got, want)
		}
	}
}

func TestWhyAMessageConcernsAMember(t *testing.T) {
	root := uuid.New()
	plain := posted{}
	direct := posted{direct: true}
	reply := posted{message: dbgen.Message{ThreadRootID: &root}, rootID: &root}
	place := int64(3)
	also := posted{message: dbgen.Message{ThreadRootID: &root, ConversationSeq: &place}, seq: place}
	everybody := posted{everyone: true}
	here := posted{everyone: true, connectedOnly: true}
	cases := []struct {
		name  string
		about posted
		who   candidate
		want  string
	}{
		{"mentions only, not named", plain, candidate{}, ""},
		{"named", plain, candidate{named: true}, noteMention},
		{"named, and wants everything", plain, candidate{named: true, all: true}, noteMention},
		{"wants everything in a channel", plain, candidate{all: true}, noteMessage},
		{"wants everything in a direct message", direct, candidate{all: true}, noteDirect},
		{"a direct message turned down to mentions", direct, candidate{}, ""},
		{"a word", plain, candidate{keyword: "invoice"}, noteKeyword},
		{"a word and named", plain, candidate{named: true, keyword: "invoice"}, noteMention},
		{"a word and wants everything", plain, candidate{all: true, keyword: "invoice"}, noteKeyword},
		// It would otherwise lose its place in the badge of the icon.
		{"a word in a direct message", direct, candidate{all: true, keyword: "invoice"}, noteDirect},
		{"a word in a direct message turned down to mentions", direct, candidate{keyword: "invoice"}, noteKeyword},
		{"a word and <@channel>", everybody, candidate{status: openapi.Offline, keyword: "invoice"}, noteMention},
		{"a word and <@here> for somebody offline", here, candidate{status: openapi.Offline, keyword: "invoice"}, noteKeyword},
		// The queries hand out only those who follow the thread, are named or listen for a word.
		{"an answer for a follower", reply, candidate{follows: true}, noteThread},
		{"an answer with a word for a follower", reply, candidate{follows: true, keyword: "invoice"}, noteThread},
		{"an answer with a word for somebody else", reply, candidate{keyword: "invoice"}, noteKeyword},
		{"an answer that names and has a word", reply, candidate{named: true, keyword: "invoice"}, noteMention},
		{"an answer also in the conversation, mentions only", also, candidate{}, ""},
		{"an answer also in the conversation for who wants everything", also, candidate{all: true}, noteMessage},
		{"an answer that names", reply, candidate{named: true}, noteMention},
		{"<@channel> for somebody offline", everybody, candidate{status: openapi.Offline}, noteMention},
		{"<@here> for somebody offline", here, candidate{status: openapi.Offline}, ""},
		{"<@here> for somebody away", here, candidate{status: openapi.Away}, noteMention},
		{"<@here> for somebody online", here, candidate{status: openapi.Online}, noteMention},
		{"<@here> for somebody offline who wants everything", here, candidate{status: openapi.Offline, all: true}, noteMessage},
		{"<@here> for somebody connected who wants everything", here, candidate{status: openapi.Away, all: true}, noteMention},
		{"<@here> for somebody offline who is named", here, candidate{status: openapi.Offline, named: true}, noteMention},
	}
	for _, tc := range cases {
		got, concerned := tc.about.reason(tc.who)
		if got != tc.want || concerned != (tc.want != "") {
			t.Errorf("%s: reason = %q, %v, want %q", tc.name, got, concerned, tc.want)
		}
	}
}

// Where a member is costs a look-up in the store: the job asks only where the answer changes something.
func TestTheJobAsksWhereAMemberIsOnlyWhenItMatters(t *testing.T) {
	here := posted{everyone: true, connectedOnly: true}
	cases := []struct {
		name  string
		about posted
		who   candidate
		want  bool
	}{
		{"no channel but the browser", posted{}, candidate{named: true}, false},
		{"wants a push", posted{}, candidate{named: true, push: true}, true},
		{"wants e-mails", posted{}, candidate{all: true, email: true}, true},
		{"<@here> decides", here, candidate{}, true},
		{"<@here>, but named anyway", here, candidate{named: true}, false},
		// Whether it reaches them as a mention or as one message among others depends on where they are.
		{"<@here> for somebody who wants everything", here, candidate{all: true}, true},
		{"<@channel>", posted{everyone: true}, candidate{}, false},
	}
	for _, tc := range cases {
		if got := tc.about.asks(tc.who); got != tc.want {
			t.Errorf("%s: asks = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestTheTitleOfANotificationSaysWhoWroteWhere(t *testing.T) {
	cases := []struct {
		language string
		reply    bool
		place    string
		want     string
	}{
		{"en", false, "#general", "Ada in #general (Acme)"},
		{"de", false, "#general", "Ada in #general (Acme)"},
		{"en", false, "", "Ada (Acme)"},
		{"en", true, "#general", "Ada in a thread in #general (Acme)"},
		{"de", true, "#general", "Ada im Thread in #general (Acme)"},
		{"en", true, "", "Ada in a thread (Acme)"},
		{"de", true, "", "Ada im Thread (Acme)"},
	}
	for _, tc := range cases {
		if got := notificationTitle(tc.language, tc.reply, "Ada", tc.place, "Acme"); got != tc.want {
			t.Errorf("title(%s, reply %v, %q) = %q, want %q", tc.language, tc.reply, tc.place, got, tc.want)
		}
	}
}

func TestTheTitleOfANotificationBeginsWithThePriority(t *testing.T) {
	important, urgent, unknown := openapi.Important, openapi.Urgent, openapi.MessagePriority("extreme")
	cases := []struct {
		language string
		priority *openapi.MessagePriority
		want     string
	}{
		{"en", nil, "Ada in #general (Acme)"},
		{"de", nil, "Ada in #general (Acme)"},
		{"en", &important, "Important: Ada in #general (Acme)"},
		{"de", &important, "Wichtig: Ada in #general (Acme)"},
		{"en", &urgent, "Urgent: Ada in #general (Acme)"},
		{"de", &urgent, "Dringend: Ada in #general (Acme)"},
		// A pod of a later release may know more of them.
		{"en", &unknown, "Ada in #general (Acme)"},
	}
	for _, tc := range cases {
		if got := priorityTitle(tc.language, "Ada in #general (Acme)", tc.priority); got != tc.want {
			t.Errorf("title(%s, %v) = %q, want %q", tc.language, tc.priority, got, tc.want)
		}
	}
}

func TestTheBodyOfANotificationReadsWithoutIDs(t *testing.T) {
	bob, open, hidden, design, party := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	channels := map[uuid.UUID]string{open: "open"}
	message := func(body string) openapi.Message {
		return openapi.Message{
			Body: body, Kind: openapi.Text, Author: openapi.MemberRef{Name: "Ada"},
			Mentions:      []openapi.MemberRef{{Id: bob, Name: "Bob"}},
			GroupMentions: []openapi.GroupRef{{Id: design, Handle: "design"}},
			CustomEmoji:   &[]openapi.CustomEmojiRef{{Id: party, Name: "party_parrot"}},
		}
	}
	files := func(names ...string) openapi.Message {
		m := message("")
		for _, name := range names {
			m.Attachments = append(m.Attachments, openapi.File{Name: name})
		}
		return m
	}
	action := message("waves at <@" + bob.String() + ">")
	action.Kind = openapi.Action
	cases := []struct {
		name     string
		language string
		message  openapi.Message
		want     string
	}{
		{"plain", "en", message("hello"), "hello"},
		{"a member", "en", message("hi <@" + bob.String() + ">!"), "hi @Bob!"},
		{"somebody unknown", "en", message("hi <@" + uuid.NewString() + ">"), "hi @…"},
		{"a channel the reader sees", "en", message("see <#" + open.String() + ">"), "see #open"},
		{"a channel the reader does not see", "en", message("see <#" + hidden.String() + ">"), "see #…"},
		{"everybody", "en", message("<@channel> and <@here>"), "@channel and @here"},
		{"a group", "en", message("hi <@&" + design.String() + ">"), "hi @design"},
		{"a group that is gone", "en", message("hi <@&" + uuid.NewString() + ">"), "hi @…"},
		{"an emoji of the space", "en", message("yay <:" + party.String() + ">"), "yay :party_parrot:"},
		{"an emoji the message does not name", "en", message("yay <:" + design.String() + ">"), "yay <:" + design.String() + ">"},
		{"several lines", "en", message("one\n\n  two\tthree "), "one two three"},
		{"markup stays", "en", message("**bold** `code`"), "**bold** `code`"},
		{"an action", "en", action, "Ada waves at @Bob"},
		{"one file", "en", files("a.txt"), "File: a.txt"},
		{"files", "en", files("a.txt", "b.png"), "Files: a.txt, b.png"},
		{"one file, German", "de", files("a.txt"), "Datei: a.txt"},
		{"files, German", "de", files("a.txt", "b.png"), "Dateien: a.txt, b.png"},
		{"nothing at all", "en", message("  "), ""},
	}
	for _, tc := range cases {
		if got := notificationBody(tc.language, tc.message, channels); got != tc.want {
			t.Errorf("%s: body = %q, want %q", tc.name, got, tc.want)
		}
	}

	// Cut by characters, not bytes, and only when there is more than fits.
	exact := strings.Repeat("ß", maxNotificationBody)
	if got := notificationBody("en", message(exact), nil); got != exact {
		t.Errorf("a text of exactly %d characters was cut to %d", maxNotificationBody, utf8.RuneCountInString(got))
	}
	long := notificationBody("en", message(exact+"ß"), nil)
	if utf8.RuneCountInString(long) != maxNotificationBody || !strings.HasSuffix(long, "ß…") || !utf8.ValidString(long) {
		t.Errorf("a longer text is shown in %d characters: %q", utf8.RuneCountInString(long), long)
	}
	// A name is put in before the cut: an id never shows half.
	if got := notificationBody("en", message(strings.Repeat("a", 190)+" <@"+bob.String()+"> and more to say"), nil); !strings.HasSuffix(got, " @Bob and…") {
		t.Errorf("cut next to a mention: %q", got)
	}
}

// A reminder is no unread message: the e-mail says why it comes, alone and beside others.
func TestTheEmailSaysWhatAReminderIs(t *testing.T) {
	reminder := digestLine{place: "#general", kind: noteReminder, count: 2}
	mention := digestLine{place: "#general", kind: noteMention, count: 1}
	for _, test := range []struct {
		language        string
		lines           []digestLine
		more            bool
		subject, line   string
		unread, reminds bool
	}{
		{"en", []digestLine{reminder}, false, "Reminder in the space “Acme”", "#general: 2 reminders", false, true},
		{"de", []digestLine{reminder}, false, "Erinnerung im Space „Acme“", "#general: 2 Erinnerungen", false, true},
		{"en", []digestLine{reminder, mention}, false, "Unread in the space “Acme”", "#general: 2 reminders", true, true},
		{"de", []digestLine{reminder, mention}, false, "Ungelesenes im Space „Acme“", "#general: 2 Erinnerungen", true, true},
		// What is left out may be anything.
		{"en", []digestLine{reminder}, true, "Unread in the space “Acme”", "#general: 2 reminders", true, true},
		{"en", []digestLine{mention}, false, "Unread in the space “Acme”", "#general: 1 mention", true, false},
	} {
		letter := digestLetter(test.language, "Acme", "https://nacho.example/s/acme", test.lines, test.more)
		notes := strings.Join(letter.Notes, " ")
		unread := strings.Contains(notes, "have not read something") || strings.Contains(notes, "nicht gelesen hast")
		reminds := strings.Contains(notes, "“Saved”") || strings.Contains(notes, "„Gespeichert“")
		if letter.Subject != test.subject || letter.List[0] != test.line || unread != test.unread || reminds != test.reminds {
			t.Errorf("%s with %+v: %+v", test.language, test.lines, letter)
		}
	}
}

// The e-mail counts messages with a keyword, says where one changes them, and does not name the word.
func TestTheEmailCountsMessagesWithAKeyword(t *testing.T) {
	for _, test := range []struct {
		language, line string
		count          int64
		note           string
	}{
		{"en", "#general: 1 message with a keyword", 1, "You change your keywords under “Notifications”"},
		{"en", "#general: 2 messages with keywords", 2, "You change your keywords under “Notifications”"},
		{"de", "#general: 1 Nachricht mit einem Schlüsselwort", 1, "Deine Schlüsselwörter änderst du unter „Benachrichtigungen“"},
		{"de", "#general: 2 Nachrichten mit Schlüsselwörtern", 2, "Deine Schlüsselwörter änderst du unter „Benachrichtigungen“"},
	} {
		letter := digestLetter(test.language, "Acme", "https://nacho.example/s/acme", []digestLine{{place: "#general", kind: noteKeyword, count: test.count}}, false)
		if letter.List[0] != test.line || !strings.Contains(strings.Join(letter.Notes, " "), test.note) {
			t.Errorf("%s: %+v", test.language, letter)
		}
		if other := digestLetter(test.language, "Acme", "https://nacho.example/s/acme", []digestLine{{place: "#general", kind: noteMention, count: 1}}, false); strings.Contains(strings.Join(other.Notes, " "), test.note) {
			t.Errorf("%s without a keyword: %+v", test.language, other)
		}
	}
}

func TestTheEmailAboutUnreadMessagesCountsAndDoesNotQuote(t *testing.T) {
	lines := []digestLine{
		{place: "#general", kind: noteMention, count: 1},
		{place: "#general", kind: noteMention, count: 3},
		{place: "#general", kind: noteThread, count: 1},
		{place: "#general", kind: noteThread, count: 2},
		{place: "Ada", kind: noteDirect, count: 1},
		{place: "#random", kind: noteMessage, count: 12},
	}
	english := digestLetter("en", "Acme", "https://nacho.example/s/acme", lines, false)
	wantEnglish := []string{
		"#general: 1 mention", "#general: 3 mentions", "#general: 1 reply in a thread", "#general: 2 replies in threads",
		"Ada: 1 message", "#random: 12 messages",
	}
	if !slices.Equal(english.List, wantEnglish) {
		t.Errorf("list = %q, want %q", english.List, wantEnglish)
	}
	if english.Subject != "Unread in the space “Acme”" || english.Language != "en" || english.Action == nil ||
		english.Action.URL != "https://nacho.example/s/acme" || english.Action.Label != "To the space" {
		t.Errorf("letter = %+v", english)
	}

	german := digestLetter("de", "Acme", "https://nacho.example/s/acme", lines, true)
	wantGerman := []string{
		"#general: 1 Erwähnung", "#general: 3 Erwähnungen", "#general: 1 Antwort in einem Thread", "#general: 2 Antworten in Threads",
		"Ada: 1 Nachricht", "#random: 12 Nachrichten", "und weitere",
	}
	if !slices.Equal(german.List, wantGerman) {
		t.Errorf("list = %q, want %q", german.List, wantGerman)
	}
	if german.Subject != "Ungelesenes im Space „Acme“" || german.Language != "de" || german.Action.Label != "Zum Space" {
		t.Errorf("letter = %+v", german)
	}
	french := digestLetter("fr", "Acme", "https://nacho.example/s/acme", lines, true)
	wantFrench := []string{
		"#general\u00a0: 1 mention", "#general\u00a0: 3 mentions", "#general\u00a0: 1 réponse dans un thread",
		"#general\u00a0: 2 réponses dans des threads", "Ada\u00a0: 1 message", "#random\u00a0: 12 messages", "et d’autres",
	}
	if !slices.Equal(french.List, wantFrench) {
		t.Errorf("list = %q, want %q", french.List, wantFrench)
	}
	if french.Subject != "Non lu dans le space «\u00a0Acme\u00a0»" || french.Language != "fr" || french.Action.Label != "Aller dans le space" {
		t.Errorf("letter = %+v", french)
	}
	if more := digestLetter("en", "Acme", "https://nacho.example/s/acme", lines[:1], true); !slices.Equal(more.List, []string{"#general: 1 mention", "and more"}) {
		t.Errorf("list with more = %q", more.List)
	}
	// The switch for e-mails is in the profile; the level of a conversation is chosen at the conversation.
	for _, letter := range []struct {
		notes                  []string
		profile, bell, command string
	}{
		{english.Notes, "In your profile you choose whether you get such e-mails", "at the bell in its header", "/mute and /unmute"},
		{german.Notes, "In deinem Profil stellst du ein, ob du solche E-Mails bekommst", "an der Glocke in ihrer Kopfzeile", "/mute und /unmute"},
		{french.Notes, "Dans ton profil, tu choisis si tu reçois de tels e-mails", "avec la cloche dans son en-tête", "/mute et /unmute"},
	} {
		notes := strings.Join(letter.notes, " ")
		for _, want := range []string{letter.profile, letter.bell, letter.command} {
			if !strings.Contains(notes, want) {
				t.Errorf("the notes do not say %q: %q", want, notes)
			}
		}
		if strings.Contains(notes, "conversations you choose there") || strings.Contains(notes, "legst du dort fest") {
			t.Errorf("the notes send the level of a conversation to the profile: %q", notes)
		}
	}
}

func TestADirectMessageIsNamedByTheOthers(t *testing.T) {
	cases := []struct {
		language string
		others   []string
		want     string
	}{
		{"en", nil, "Direct message"},
		{"de", nil, "Direktnachricht"},
		{"en", []string{"Ada"}, "Ada"},
		{"en", []string{"Ada", "Bob", "Cy"}, "Ada, Bob, Cy"},
		{"en", []string{"Ada", "Bob", "Cy", "Dan", "Eve"}, "Ada, Bob, Cy and 2 more"},
		{"de", []string{"Ada", "Bob", "Cy", "Dan"}, "Ada, Bob, Cy und 1 weitere"},
	}
	for _, tc := range cases {
		if got := directPlace(tc.language, tc.others); got != tc.want {
			t.Errorf("directPlace(%s, %v) = %q, want %q", tc.language, tc.others, got, tc.want)
		}
	}
}
