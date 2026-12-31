package mail

import (
	"context"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	netmail "net/mail"
	"strings"
	"testing"
)

func sampleLetter() Letter {
	return Letter{
		Language:   "de",
		Subject:    "Ungelesenes im Space „Größe & Maß“",
		Greeting:   "Hallo,",
		Paragraphs: []string{"im Space „Größe & Maß“ wartet etwas auf dich.", "Zweiter Absatz."},
		List:       []string{"#allgemein: 2 Nachrichten", "<b>Ada</b>: 1 Nachricht"},
		Action:     &Action{Label: "Zum Space", URL: "https://nacho.example/s/acme?a=1&b=2"},
		Notes:      []string{"Warum du das bekommst."},
	}
}

func TestALetterIsTextWithTheLinkWrittenOut(t *testing.T) {
	message := sampleLetter().Message("ada@example.com")
	want := `Hallo,

im Space „Größe & Maß“ wartet etwas auf dich.

Zweiter Absatz.

– #allgemein: 2 Nachrichten
– <b>Ada</b>: 1 Nachricht

Zum Space:
https://nacho.example/s/acme?a=1&b=2

Warum du das bekommst.
`
	if message.To != "ada@example.com" || message.Subject != "Ungelesenes im Space „Größe & Maß“" || message.Body != want {
		t.Errorf("message = %q, %q:\n%s", message.To, message.Subject, message.Body)
	}
}

// French puts a space before a colon, one that keeps the two on a line.
func TestTheLinkOfALetterIsAnnouncedAsTheLanguageWritesIt(t *testing.T) {
	letter := sampleLetter()
	letter.Language = "fr"
	letter.Action.Label = "Aller dans le space"
	if body := letter.Message("ada@example.com").Body; !strings.Contains(body, "\n\nAller dans le space\u00a0:\nhttps://") {
		t.Errorf("body = %q", body)
	}
}

// What people have typed (names of spaces, channels and members) stands in the HTML as text, never as markup.
func TestTheHTMLOfALetterSaysTheSameAndTakesNothingAsMarkup(t *testing.T) {
	page := sampleLetter().Message("ada@example.com").HTML
	for _, part := range []string{
		`<html lang="de">`,
		"Hallo,",
		"im Space „Größe &amp; Maß“ wartet etwas auf dich.",
		"Zweiter Absatz.",
		"#allgemein: 2 Nachrichten",
		"&lt;b&gt;Ada&lt;/b&gt;: 1 Nachricht",
		`href="https://nacho.example/s/acme?a=1&amp;b=2"`,
		">Zum Space</a>",
		"https://nacho.example/s/acme?a=1&amp;b=2</p>",
		"Warum du das bekommst.",
	} {
		if !strings.Contains(page, part) {
			t.Errorf("the HTML lacks %q:\n%s", part, page)
		}
	}
	// Nothing is loaded from anywhere: no image, no style sheet, no script.
	for _, part := range []string{"<img", "<link", "<script", "url(", "<b>Ada"} {
		if strings.Contains(page, part) {
			t.Errorf("the HTML contains %q:\n%s", part, page)
		}
	}
}

func TestALinkThatIsNoneDoesNotBecomeOne(t *testing.T) {
	letter := sampleLetter()
	letter.Action.URL = "javascript:alert(1)"
	if page := letter.Message("ada@example.com").HTML; strings.Contains(page, `href="javascript:`) {
		t.Errorf("the HTML links to a script:\n%s", page)
	}
}

func TestALetterWithoutListAndActionLeavesThemOut(t *testing.T) {
	message := Letter{Language: "en", Subject: "Hello", Greeting: "Hello,", Paragraphs: []string{"Just this."}}.Message("ada@example.com")
	if message.Body != "Hello,\n\nJust this.\n" {
		t.Errorf("body = %q", message.Body)
	}
	if strings.Contains(message.HTML, "<ul") || strings.Contains(message.HTML, "<a ") {
		t.Errorf("the HTML shows a list or a link:\n%s", message.HTML)
	}
}

func TestSendDeliversALetterAsTextAndHTML(t *testing.T) {
	fake := newServer(t)
	letter := sampleLetter().Message("ada@example.com")
	if err := fake.sender(t).Send(context.Background(), letter); err != nil {
		t.Fatal(err)
	}
	fake.wait(t)

	message, err := netmail.ReadMessage(strings.NewReader(fake.data))
	if err != nil {
		t.Fatal(err)
	}
	kind, params, err := mime.ParseMediaType(message.Header.Get("Content-Type"))
	if err != nil || kind != "multipart/alternative" {
		t.Fatalf("Content-Type = %q (%v)", message.Header.Get("Content-Type"), err)
	}
	parts := multipart.NewReader(message.Body, params["boundary"])
	var kinds, bodies []string
	for {
		part, err := parts.NextRawPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if got := part.Header.Get("Content-Transfer-Encoding"); got != "quoted-printable" {
			t.Errorf("part is encoded as %q", got)
		}
		decoded, err := io.ReadAll(quotedprintable.NewReader(part))
		if err != nil {
			t.Fatal(err)
		}
		kinds = append(kinds, part.Header.Get("Content-Type"))
		bodies = append(bodies, strings.ReplaceAll(string(decoded), "\r\n", "\n"))
	}
	// The richer version comes last: a mail program shows the last one it can.
	if len(kinds) != 2 || kinds[0] != "text/plain; charset=utf-8" || kinds[1] != "text/html; charset=utf-8" {
		t.Fatalf("parts = %q", kinds)
	}
	if bodies[0] != letter.Body {
		t.Errorf("text arrived as\n%q\nwant\n%q", bodies[0], letter.Body)
	}
	if bodies[1] != letter.HTML {
		t.Errorf("HTML arrived as\n%q\nwant\n%q", bodies[1], letter.HTML)
	}
}
