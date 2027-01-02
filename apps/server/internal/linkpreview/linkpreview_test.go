package linkpreview

import (
	"encoding/json"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func own(host string) bool {
	return host == "app.nacho.example" || strings.HasSuffix(host, ".app.nacho.example")
}

func TestLinks(t *testing.T) {
	for _, tc := range []struct {
		name string
		text string
		want []string
	}{
		{"a bare link", "see https://example.com/a?b=c for more", []string{"https://example.com/a?b=c"}},
		{"www without scheme", "www.example.com/page", []string{"http://www.example.com/page"}},
		{"punctuation after it", "Look: https://example.com/x. Or (https://example.org/y)!", []string{"https://example.com/x", "https://example.org/y"}},
		{"parentheses in it", "https://en.wikipedia.org/wiki/Go_(game), right", []string{"https://en.wikipedia.org/wiki/Go_(game)"}},
		{"markup around it", "*https://example.com/bold*", []string{"https://example.com/bold"}},
		{"a link with text", "[the docs](https://example.com/docs) and [other](<https://example.org/a b>)", []string{"https://example.com/docs", "https://example.org/a%20b"}},
		{"a link as its own text", "[https://example.com/text](https://example.com/target)", []string{"https://example.com/target"}},
		{"in angle brackets", "<https://example.com/auto>", []string{"https://example.com/auto"}},
		{"the first three", "https://a.example https://b.example https://c.example https://d.example", []string{"https://a.example", "https://b.example", "https://c.example"}},
		{"the same twice", "https://a.example and https://a.example and https://b.example", []string{"https://a.example", "https://b.example"}},
		{"the same in other case", "https://A.example/Path and https://a.EXAMPLE/Path", []string{"https://a.example/Path"}},
		{"an address and a name that IDNA does not take", "<https://[2606:4700::1111]/> https://foo_bar.example.com/", []string{"https://[2606:4700::1111]/", "https://foo_bar.example.com/"}},
		{"in the order they stand", "[x](https://b.example) https://a.example <https://c.example>", []string{"https://b.example", "https://a.example", "https://c.example"}},
		{"in inline code", "run `curl https://inside.example` or see https://outside.example", []string{"https://outside.example"}},
		{"in inline code of two backticks", "``a ` https://inside.example`` https://outside.example", []string{"https://outside.example"}},
		{"a backtick without its pair", "`https://outside.example", []string{"https://outside.example"}},
		{"in a fenced block", "```\nhttps://inside.example\n```\nhttps://outside.example", []string{"https://outside.example"}},
		{"in a fenced block with tildes", "~~~go\nhttps://inside.example\n~~~~\nhttps://outside.example", []string{"https://outside.example"}},
		{"in a formula", "$$https://inside.example$$ https://outside.example", []string{"https://outside.example"}},
		{"two dollar signs in addresses", "https://one.example/a$$b and https://two.example/c$$d", []string{"https://one.example/a$$b", "https://two.example/c$$d"}},
		{"two dollar signs in a target", "[a](https://one.example/$$b$$) <https://two.example/$$c$$>", []string{"https://one.example/$$b$$", "https://two.example/$$c$$"}},
		{"a formula right behind a link", "[a](https://one.example)$$https://inside.example$$", []string{"https://one.example"}},
		{"a formula right behind a link with a space in it", "[a]( https://one.example)$$https://inside.example$$", []string{"https://one.example"}},
		{"two dollar signs behind a number as the host", "[a](https://[2606:4700::1111]/$$x$$) <https://[::1]/$$y$$>", []string{"https://[2606:4700::1111]/$$x$$", "https://[::1]/$$y$$"}},
		{"in a formula on lines of its own", "$$\nhttps://inside.example\n$$\nhttps://outside.example", []string{"https://outside.example"}},
		{"in a heading and in a table", "# https://a.example\n| https://b.example | c |\n|--|--|\n| d | https://c.example| https://hidden.example |", []string{"https://a.example", "https://b.example", "https://c.example"}},
		{"in a fence that never closes", "https://before.example\n```\nhttps://inside.example", []string{"https://before.example"}},
		{"in a fence in a quote", "> ```\n> https://inside.example\n> ```\n> https://outside.example", []string{"https://outside.example"}},
		{"in an indented block", "Code:\n\n    https://inside.example\n\nhttps://outside.example", []string{"https://outside.example"}},
		{"in a fence that opens an item", "1. ```\n   https://inside.example\n   ```\n2. https://outside.example", []string{"https://outside.example"}},
		{"in a fence deep in a list", "10. a\n    - b\n\n      ```\n      https://inside.example\n\n      ```\n    - https://outside.example", []string{"https://outside.example"}},
		{"after a fence that ends with its quote", "> ```\n> https://inside.example\nhttps://outside.example", []string{"https://outside.example"}},
		{"after a fence that ends with its item", "- ```\n  https://inside.example\n\nhttps://outside.example", []string{"https://outside.example"}},
		{"in an indented block in an item", "- item\n\n      https://inside.example", nil},
		{"indented under a list item", "- item\n\n    https://item.example", []string{"https://item.example"}},
		{"to the installation in full-width letters", "https://ａｐｐ.nacho.example/s/acme https://other.example", []string{"https://other.example"}},
		{"to the installation", "https://app.nacho.example/s/acme and https://x.app.nacho.example/ and https://other.example", []string{"https://other.example"}},
		{"other schemes", "ftp://example.com mailto:a@example.com http://example.com:80/ok", []string{"http://example.com:80/ok"}},
		{"another port is the guard's to refuse", "https://example.com:8443/", []string{"https://example.com:8443/"}},
		{"a host without a dot", "http://localhost/ and <http://localhost/a>", []string{"http://localhost/", "http://localhost/a"}},
		{"the syntax of a picture is a link: the client reads no pictures", "![alt](https://a.example/p.png)", []string{"https://a.example/p.png"}},
		{"a reference definition is text with a link: the client reads no definitions", "[ref]: https://b.example", []string{"https://b.example"}},
		{"credentials", "https://user:secret@example.com/", nil},
		{"inside a word", "xhttps://example.com xwww.example.com 1www.example.com", nil},
		{"www after a sign", "„www.a.example“ (www.b.example) web:www.c.example", []string{"http://www.a.example%E2%80%9C", "http://www.b.example", "http://www.c.example"}},
		{"mentions are no links", "<@0190b7f6-0000-7000-8000-000000000001> <#0190b7f6-0000-7000-8000-000000000002>", nil},
		{"nothing", "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, formulas := range settingsFor(tc.text) {
				if got := Links(tc.text, formulas, own, 3); !slices.Equal(got, tc.want) {
					t.Fatalf("formulas %t: got %q, want %q", formulas, got, tc.want)
				}
			}
		})
	}
}

// settingsFor returns the settings for formulas a text is read with: both, as long as it has no signs of one.
func settingsFor(text string) []bool {
	if strings.Contains(text, formulaSign) {
		return []bool{true}
	}
	return []bool{true, false}
}

// Where the space has no formulas, two dollar signs are text, and what stands between them reads like any other text.
func TestWithoutFormulasDollarSignsAreText(t *testing.T) {
	for text, want := range map[string]struct {
		links []string
		says  []string
		reads string
	}{
		"$$https://a.example$$ b": {[]string{"https://a.example$$"}, []string{"$$" + Gap + " b"}, "$$https://a.example$$ b"},
		"a $$b$$":                 {nil, []string{"a $$b$$"}, "a $$b$$"},
		"$$\na\n\n# b\n$$\nhttps://c.example": {
			[]string{"https://c.example"}, []string{"$$\na", "b", "$$\n" + Gap}, "$$\na\n\nb\n$$\nhttps://c.example",
		},
		"$$ `https://a.example $$` https://b.example": {
			[]string{"https://b.example"}, []string{"$$ " + strings.Repeat(Gap, 22) + " " + Gap}, "$$ `https://a.example $$` https://b.example",
		},
		"$$\n- https://a.example\n\n|a|b|\n|--|--|\n|c|https://b.example|": {
			[]string{"https://a.example", "https://b.example"}, []string{"$$", Gap, "a", "b", "c", Gap}, "$$\n- https://a.example\n\na b\n\nc https://b.example",
		},
	} {
		if got := Links(text, false, own, 3); !slices.Equal(got, want.links) {
			t.Errorf("Links(%q) = %q, want %q", text, got, want.links)
		}
		if got := Text(text, false); !slices.Equal(got, want.says) {
			t.Errorf("Text(%q) = %q, want %q", text, got, want.says)
		}
		if got := Unstructured(text, false); got != want.reads {
			t.Errorf("Unstructured(%q) = %q, want %q", text, got, want.reads)
		}
	}
}

// What readers see of a text, with a gap where code or an address stood. More cases, down to the words, are in
// internal/chat/testdata/keywords.json.
func TestText(t *testing.T) {
	for text, want := range map[string][]string{
		"":                                     nil,
		"one\ntwo":                             {"one\ntwo"},
		"one\n\ntwo":                           {"one", "two"},
		"a `b c` d":                            {"a " + strings.Repeat(Gap, 5) + " d"},
		"~~~\nb\n~~~":                          nil,
		"a [b](https://example.com/c \"d\") e": {"a [b]  e"},
		"a https://example.com/b. c":           {"a " + Gap + ". c"},
		"a <https://example.com/b> c":          {"a " + Gap + " c"},
		"a b@example.com c <d@example.com>":    {"a " + Gap + " c " + Gap},
		"- a\n- b":                             {"a", "b"},
		"1. a\nb\n\n   c\n2. d":                {"a\nb", "c", "d"},
		"a\n2026. b":                           {"a\n2026. b"},
		"a\n> b\nc":                            {"a", "b\nc"},
		"# a\nb\n---\nc":                       {"a", "b\n---\nc"},
		"a\n# b #\n#c":                         {"a", "b", "#c"},
		"a | b\n:-|-\n c |\n\nd":               {"a", "b", "c", "d"},
		"a $$b$$ $c$":                          {"a " + strings.Repeat(Gap, 5) + " $c$"},
		"a\n$$\nb\n$$\nc":                      {"a", "c"},
		"a\n$$\nb\n$$$\nc":                     {"a", "c"},
		"-\ta\n\n\tb\n\n\t\tc":                 {"a", "b"},
		"a &amp; b &nothing; c":                {"a & b &nothing; c"},
	} {
		for _, formulas := range settingsFor(text) {
			if got := Text(text, formulas); !slices.Equal(got, want) {
				t.Errorf("Text(%q, %t) = %q, want %q", text, formulas, got, want)
			}
		}
	}
}

// The client reads the same texts in its tests (apps/web/tests/unit/plain-text.test.mjs).
func TestATextReadsInOneLine(t *testing.T) {
	raw, err := os.ReadFile("testdata/unstructured.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Text, Reads string
		// Formulas is the setting the case is about; without it, both read the same.
		Formulas *bool
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		for _, formulas := range []bool{true, false} {
			if tc.Formulas != nil && *tc.Formulas != formulas {
				continue
			}
			if got := strings.Join(strings.Fields(Unstructured(tc.Text, formulas)), " "); got != tc.Reads {
				t.Errorf("%s, formulas %t: got %q, want %q", tc.Name, formulas, got, tc.Reads)
			}
		}
	}
}

// A table that the client shows as text is text here, too: its limits are the same.
func TestATableAboveTheLimitsIsText(t *testing.T) {
	table := func(columns, rows int) string {
		return "|" + strings.Repeat("a|", columns) + "\n|" + strings.Repeat("-|", columns) + "\n" + strings.Repeat("b\n", rows)
	}
	for _, tc := range []struct {
		name  string
		text  string
		cells int
	}{
		{"the largest", table(maxTableColumns, maxTableRows), maxTableColumns + maxTableRows},
		{"a column too many", table(maxTableColumns+1, 1), 1},
		{"a row too many", table(1, maxTableRows+1), 1},
		{"one more behind the largest", table(maxTableColumns, maxTableRows) + "\n" + table(1, 1), maxTableColumns + maxTableRows + 1},
		{"a wide header above thousands of rows", table(500, 4500), 1},
	} {
		start := time.Now()
		if got := len(Text(tc.text, true)); got != tc.cells {
			t.Errorf("%s: %d paragraphs and cells, want %d", tc.name, got, tc.cells)
		}
		if took := time.Since(start); took > time.Second {
			t.Errorf("%s: took %v", tc.name, took)
		}
	}
}

func TestALinkTooLongGetsNoPreview(t *testing.T) {
	long := "https://example.com/" + strings.Repeat("a", MaxURLLength)
	if got := Links(long+" https://short.example", true, own, 3); !slices.Equal(got, []string{"https://short.example"}) {
		t.Fatalf("got %q", got)
	}
	// Shorter as written, longer as an address: every ä takes six bytes once escaped.
	escaped := "https://example.com/" + strings.Repeat("ä", 700)
	if got := Links(escaped+" https://short.example", true, own, 3); !slices.Equal(got, []string{"https://short.example"}) {
		t.Fatalf("got %d links, the first %d bytes long", len(got), len(got[0]))
	}
}

func TestOnlyAHostInASCIIIsLowerCased(t *testing.T) {
	// U+0130 becomes "i" in Go's lower case but "i̇" under IDNA: the host as written stays, as an address
	// escaped.
	if got := Links("https://İX.example/a", true, own, 3); !slices.Equal(got, []string{"https://%C4%B0X.example/a"}) {
		t.Fatalf("got %q", got)
	}
}

func base(t *testing.T) *url.URL {
	t.Helper()
	address, err := url.Parse("https://example.com/blog/post?id=1")
	if err != nil {
		t.Fatal(err)
	}
	return address
}

func TestReadPrefersOpenGraph(t *testing.T) {
	page := Read([]byte(`<!doctype html><html><head>
		<title>Plain title</title>
		<meta name="twitter:title" content="Twitter title">
		<meta property="og:title" content="  Open   Graph
			title ">
		<meta property="og:description" content="What it is &amp; why">
		<meta property="og:site_name" content="Example">
		<meta property="og:image" content="/images/card.png">
		<meta name="description" content="not read">
	</head><body><meta property="og:title" content="in the body"></body></html>`), "text/html; charset=utf-8", base(t))
	if page.Title != "Open Graph title" || page.Description != "What it is & why" || page.SiteName != "Example" {
		t.Fatalf("page %+v", page)
	}
	if page.Image == nil || page.Image.String() != "https://example.com/images/card.png" {
		t.Fatalf("image %v", page.Image)
	}
}

func TestReadFallsBackToTwitterAndTitle(t *testing.T) {
	page := Read([]byte(`<html><head><title>The &lt;title&gt;</title>
		<meta name="twitter:description" content="From the card">
		<meta name="twitter:image" content="https://cdn.example/x.jpg"></head></html>`), "text/html", base(t))
	if page.Title != "The <title>" || page.Description != "From the card" || page.Image.String() != "https://cdn.example/x.jpg" {
		t.Fatalf("page %+v", page)
	}
}

func TestReadWithoutTagsIsEmpty(t *testing.T) {
	page := Read([]byte(`<html><head><meta name="description" content="not read"></head><body><h1>Hi</h1></body></html>`), "text/html", base(t))
	if !page.Empty() || page.Image != nil {
		t.Fatalf("page %+v", page)
	}
}

func TestReadDecodesOtherEncodings(t *testing.T) {
	latin1 := []byte("<html><head><title>Gr\xfc\xdfe aus K\xf6ln</title></head></html>")
	if page := Read(latin1, "text/html; charset=ISO-8859-1", base(t)); page.Title != "Grüße aus Köln" {
		t.Fatalf("from the header: %q", page.Title)
	}
	named := []byte("<html><head><meta charset=\"windows-1252\"><title>\x93Quoted\x94</title></head></html>")
	if page := Read(named, "text/html", base(t)); page.Title != "“Quoted”" {
		t.Fatalf("from the page: %q", page.Title)
	}
}

func TestReadShortensAndCleansTexts(t *testing.T) {
	long := strings.Repeat("word ", 100)
	page := Read([]byte(`<head><meta property="og:title" content="`+long+`"><meta property="og:description" content="a&#8203;b&#x202e;c&#7;d"></head>`), "text/html", base(t))
	if n := len([]rune(page.Title)); n > MaxTitleLength || !strings.HasSuffix(page.Title, "word…") {
		t.Fatalf("title of %d characters: %q", n, page.Title)
	}
	if page.Description != "abcd" {
		t.Fatalf("description %q", page.Description)
	}
}

func TestReadRefusesImagesThatAreNoWebAddress(t *testing.T) {
	for _, image := range []string{"javascript:alert(1)", "data:image/png;base64,AAAA", "ftp://example.com/x.png", "//"} {
		page := Read([]byte(`<head><meta property="og:image" content="`+image+`"><title>t</title></head>`), "text/html", base(t))
		if page.Image != nil {
			t.Errorf("%s: %v", image, page.Image)
		}
	}
}
