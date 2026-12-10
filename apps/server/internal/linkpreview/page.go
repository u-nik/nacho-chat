package linkpreview

import (
	"bytes"
	"net/url"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// What a preview keeps of a page, in characters (code points).
const (
	MaxTitleLength       = 200
	MaxDescriptionLength = 300
	MaxSiteNameLength    = 100
)

// Page is what a page says about itself.
type Page struct {
	Title       string
	Description string
	SiteName    string
	// Image is the address of its picture, nil without one.
	Image *url.URL
}

// Empty reports whether there is nothing to show: a preview needs a title or a description.
func (p Page) Empty() bool {
	return p.Title == "" && p.Description == ""
}

// The properties a page is read for, each with the field it fills, best first.
var (
	titleKeys       = []string{"og:title", "twitter:title"}
	descriptionKeys = []string{"og:description", "twitter:description"}
	siteNameKeys    = []string{"og:site_name"}
	imageKeys       = []string{"og:image", "og:image:secure_url", "og:image:url", "twitter:image", "twitter:image:src"}
)

// Read reads the head of an HTML page: the properties of Open Graph (og:) and of Twitter cards
// (twitter:) and the <title>, nothing else. contentType is what the header of the answer says; the page
// may name its encoding itself. base is the address the page came from: a picture may be given relative
// to it.
func Read(body []byte, contentType string, base *url.URL) Page {
	encoding, _, _ := charset.DetermineEncoding(body, contentType)
	if decoded, err := encoding.NewDecoder().Bytes(body); err == nil {
		body = decoded
	}
	found := map[string]string{}
	var title string
	inTitle := false
	tokens := html.NewTokenizer(bytes.NewReader(body))
read:
	for {
		switch tokens.Next() {
		case html.ErrorToken:
			break read
		case html.StartTagToken, html.SelfClosingTagToken:
			name, hasAttributes := tokens.TagName()
			switch string(name) {
			case "body":
				// The head is over.
				break read
			case "title":
				inTitle = title == ""
			case "meta":
				if hasAttributes {
					key, content := metaOf(tokens)
					if _, seen := found[key]; key != "" && !seen {
						found[key] = content
					}
				}
			}
		case html.EndTagToken:
			name, _ := tokens.TagName()
			switch string(name) {
			case "head":
				break read
			case "title":
				inTitle = false
			}
		case html.TextToken:
			if inTitle {
				title += string(tokens.Text())
			}
		}
	}
	page := Page{
		Title:       shown(first(found, titleKeys, title), MaxTitleLength),
		Description: shown(first(found, descriptionKeys, ""), MaxDescriptionLength),
		SiteName:    shown(first(found, siteNameKeys, ""), MaxSiteNameLength),
	}
	for _, key := range imageKeys {
		if image := imageOf(found[key], base); image != nil {
			page.Image = image
			break
		}
	}
	return page
}

// metaOf returns the property a <meta> names (property, or name for Twitter cards) and its content.
func metaOf(tokens *html.Tokenizer) (string, string) {
	var key, content string
	for {
		name, value, more := tokens.TagAttr()
		switch string(name) {
		case "property", "name":
			if candidate := strings.ToLower(strings.TrimSpace(string(value))); strings.HasPrefix(candidate, "og:") || strings.HasPrefix(candidate, "twitter:") {
				key = candidate
			}
		case "content":
			content = string(value)
		}
		if !more {
			return key, content
		}
	}
}

func first(found map[string]string, keys []string, fallback string) string {
	for _, key := range keys {
		if value := strings.TrimSpace(found[key]); value != "" {
			return value
		}
	}
	return fallback
}

// shown is a text of a page as a preview shows it: on one line, without what nobody sees and at most max
// characters long, cut after a word where one ends near the end.
func shown(text string, max int) string {
	text = validate.Shown(strings.Join(strings.Fields(text), " "))
	if utf8.RuneCountInString(text) <= max {
		return text
	}
	runes := []rune(text)[:max-1]
	cut := string(runes)
	if space := strings.LastIndexByte(cut, ' '); space > len(cut)*4/5 {
		cut = cut[:space]
	}
	return strings.TrimRight(cut, " ,.;:-") + "…"
}

// imageOf is the address of a picture as a page names it, nil if it is none a preview may load.
func imageOf(raw string, base *url.URL) *url.URL {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > MaxURLLength {
		return nil
	}
	reference, err := url.Parse(raw)
	if err != nil || (reference.Host == "" && reference.Path == "") {
		return nil
	}
	image := base.ResolveReference(reference)
	if (image.Scheme != "http" && image.Scheme != "https") || image.Host == "" || len(image.String()) > MaxURLLength {
		return nil
	}
	return image
}
