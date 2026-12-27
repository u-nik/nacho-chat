package slack

import (
	"encoding/json"
	"strconv"
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The blocks of a message. What people write is one block of the type rich_text, with everything the editor of Slack
// can do; applications also use those that lay out a page.

// element is a block or a part of one, as far as its text goes. text is a string in the parts of a line and an object
// in the blocks of applications.
type element struct {
	Type     string          `json:"type"`
	Elements []element       `json:"elements"`
	Text     json.RawMessage `json:"text"`
	Fields   []element       `json:"fields"`
	// Style is a word for a list and an object for a part of a line.
	Style json.RawMessage `json:"style"`
	// Of a list: how deep it lies, and how many items came before.
	Indent int `json:"indent"`
	Offset int `json:"offset"`
	// Of a part of a line.
	URL         string `json:"url"`
	Name        string `json:"name"`
	Unicode     string `json:"unicode"`
	SkinTone    int    `json:"skin_tone"`
	UserID      string `json:"user_id"`
	ChannelID   string `json:"channel_id"`
	UsergroupID string `json:"usergroup_id"`
	Range       string `json:"range"`
	Fallback    string `json:"fallback"`
	Value       string `json:"value"`
	// Of a picture.
	ImageURL string `json:"image_url"`
	AltText  string `json:"alt_text"`
}

func stringOf(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	return value
}

// words returns the text of an object of a layout, which is either markup or plain.
func words(kind, text string) []block {
	if kind == "mrkdwn" {
		return mrkdwn(text)
	}
	return []block{{spans: emojiIn(text, 0)}}
}

func wordsOf(raw json.RawMessage) []block {
	var object struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &object) != nil {
		return nil
	}
	return words(object.Type, object.Text)
}

// names are what the plain text of a message says about whom it mentions, which the blocks give only by ID.
type names map[string]string

func namesIn(text string) names {
	found := names{}
	for rest := text; ; {
		_, after, ok := strings.Cut(rest, "<")
		if !ok {
			return found
		}
		// Up to the next bracket, whichever that is: nothing is looked at twice, however many are open.
		end := strings.IndexAny(after, "<>")
		if end < 0 {
			return found
		}
		inside := after[:end]
		if rest = after[end:]; rest[0] == '<' {
			continue
		}
		if target, label, labelled := strings.Cut(inside, "|"); labelled && len(label) <= 4*validate.MaxNameLength {
			id := strings.TrimPrefix(strings.TrimLeft(target, "@#!"), "subteam^")
			if name := shownName(strings.TrimLeft(entities.Replace(label), "@#")); validID(id) && name != "" {
				found[id] = name
			}
		}
	}
}

// blocks returns what the message says: its blocks if they have text, its plain text otherwise, and behind it what is
// attached.
func (m *rawMessage) blocks() []block {
	names := namesIn(m.Text)
	said := layout(m.Blocks, names)
	if len(write(said)) == 0 {
		said = mrkdwn(m.Text)
	}
	return append(said, attached(m.Attachments, names)...)
}

// layout reads the blocks of a message or of an attachment.
func layout(raw json.RawMessage, names names) []block {
	var elements []element
	if len(raw) == 0 || json.Unmarshal(raw, &elements) != nil {
		return nil
	}
	var blocks []block
	for _, e := range elements {
		switch e.Type {
		case "rich_text":
			blocks = append(blocks, richText(e.Elements, names)...)
		case "header":
			for _, line := range wordsOf(e.Text) {
				blocks = append(blocks, block{spans: styled(line.spans, bold)})
			}
		case "section":
			blocks = append(blocks, wordsOf(e.Text)...)
			for _, field := range e.Fields {
				blocks = append(blocks, words(field.Type, stringOf(field.Text))...)
			}
		case "context":
			for _, part := range e.Elements {
				blocks = append(blocks, words(part.Type, stringOf(part.Text))...)
			}
		case "image":
			blocks = append(blocks, picture(e.AltText, e.ImageURL)...)
		}
	}
	return blocks
}

func styled(spans []span, in style) []span {
	for i := range spans {
		spans[i].style |= in
	}
	return spans
}

func picture(name, address string) []block {
	link, ok := linkTo(address)
	if !ok {
		return nil
	}
	if strings.TrimSpace(name) == "" {
		name = address
	}
	return []block{{spans: []span{{text: name, link: link}}}}
}

// richText reads what the editor of Slack made.
func richText(elements []element, names names) []block {
	var blocks []block
	for _, e := range elements {
		switch e.Type {
		case "rich_text_section":
			blocks = append(blocks, block{spans: line(e.Elements, names)})
		case "rich_text_quote":
			blocks = append(blocks, block{kind: quote, spans: line(e.Elements, names)})
		case "rich_text_preformatted":
			blocks = append(blocks, block{kind: codeBlock, spans: line(e.Elements, names)})
		case "rich_text_list":
			for i, entry := range e.Elements {
				b := block{kind: item, depth: min(max(e.Indent, 0), maxDepth), spans: line(entry.Elements, names)}
				if stringOf(e.Style) == "ordered" {
					b.number = min(max(e.Offset, 0), 1e6) + i + 1
				}
				blocks = append(blocks, b)
			}
		}
	}
	return blocks
}

// line reads the parts of a line.
func line(elements []element, names names) []span {
	var spans []span
	for _, e := range elements {
		s := span{style: styleOf(e.Style)}
		switch e.Type {
		case "text":
			s.text = stringOf(e.Text)
		case "link":
			s.text = stringOf(e.Text)
			address, ok := linkTo(e.URL)
			if ok {
				s.link = address
			}
			if strings.TrimSpace(s.text) == "" {
				s.text = strings.TrimPrefix(e.URL, "mailto:")
			}
		case "emoji":
			s.text = emojiOf(e)
			s.style &^= code
		case "user":
			if !validID(e.UserID) {
				continue
			}
			s.mention = &Mention{Kind: MentionPerson, ID: e.UserID, Name: names[e.UserID]}
		case "channel":
			if !validID(e.ChannelID) {
				continue
			}
			s.mention = &Mention{Kind: MentionChannel, ID: e.ChannelID, Name: names[e.ChannelID]}
		case "broadcast":
			s.mention = &Mention{Kind: MentionEveryone}
			if e.Range == "here" {
				s.mention.Kind = MentionPresent
			}
		case "usergroup":
			if s.text = "@" + names[e.UsergroupID]; s.text == "@" {
				s.text += e.UsergroupID
			}
		case "color":
			s.text = e.Value
		default:
			// A date, and whatever comes to be: what it says for those who do not know it.
			if s.text = stringOf(e.Text); s.text == "" {
				s.text = e.Fallback
			}
		}
		spans = append(spans, s)
	}
	return spans
}

func styleOf(raw json.RawMessage) style {
	var given struct {
		Bold   bool `json:"bold"`
		Italic bool `json:"italic"`
		Strike bool `json:"strike"`
		Code   bool `json:"code"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &given) != nil {
		return 0
	}
	var s style
	for is, has := range map[style]bool{bold: given.Bold, italic: given.Italic, strike: given.Strike, code: given.Code} {
		if has {
			s |= is
		}
	}
	return s
}

// emojiOf returns the emoji of an element. One Slack has and we do not know by its name comes with its characters.
func emojiOf(e element) string {
	name := e.Name
	if e.SkinTone > 0 && !strings.Contains(name, toneMark) {
		name += toneMark + strconv.Itoa(e.SkinTone)
	}
	if emoji, ok := emojiNamed(name); ok {
		return emoji
	}
	var characters strings.Builder
	for _, point := range strings.Split(e.Unicode, "-") {
		if r, err := strconv.ParseInt(point, 16, 32); err == nil {
			characters.WriteRune(rune(r))
		}
	}
	if emoji := characters.String(); validate.IsEmoji(emoji) {
		return emoji
	}
	return ":" + shownName(e.Name) + ":"
}

// attachment is what applications hung on a message before there were blocks, what somebody shared of another
// conversation, and what Slack found behind a link.
type attachment struct {
	FromURL     string `json:"from_url"`
	OriginalURL string `json:"original_url"`
	Share       bool   `json:"is_share"`
	Pretext     string `json:"pretext"`
	AuthorName  string `json:"author_name"`
	Title       string `json:"title"`
	TitleLink   string `json:"title_link"`
	Text        string `json:"text"`
	Fallback    string `json:"fallback"`
	Fields      []struct {
		Title string `json:"title"`
		Value string `json:"value"`
	} `json:"fields"`
	Blocks json.RawMessage `json:"blocks"`
}

// attached returns the text of what is attached, as a quote. The preview of a link is left out: the link is in the text.
func attached(raw json.RawMessage, names names) []block {
	var list []json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &list) != nil {
		return nil
	}
	var blocks []block
	for _, raw := range list {
		var a attachment
		if json.Unmarshal(raw, &a) != nil || ((a.FromURL != "" || a.OriginalURL != "") && !a.Share) {
			continue
		}
		blocks = append(blocks, mrkdwn(a.Pretext)...)
		var inside []block
		if a.AuthorName != "" {
			inside = append(inside, block{spans: []span{{text: a.AuthorName, style: bold}}})
		}
		if a.Title != "" {
			title := span{text: entities.Replace(a.Title), style: bold}
			title.link, _ = linkTo(a.TitleLink)
			inside = append(inside, block{spans: []span{title}})
		}
		if own := layout(a.Blocks, names); len(own) > 0 {
			inside = append(inside, own...)
		} else {
			inside = append(inside, mrkdwn(a.Text)...)
		}
		for _, field := range a.Fields {
			if field.Title != "" {
				inside = append(inside, block{spans: []span{{text: entities.Replace(field.Title), style: bold}}})
			}
			inside = append(inside, mrkdwn(field.Value)...)
		}
		if len(write(inside)) == 0 {
			inside = mrkdwn(a.Fallback)
		}
		blocks = append(blocks, quoted(inside)...)
	}
	return blocks
}

// quoted puts blocks into one quote. Lists in it keep their marks as text, and code its look, line by line.
func quoted(blocks []block) []block {
	var spans []span
	for _, b := range blocks {
		if b.spans = trimmed(b); len(b.spans) == 0 {
			continue
		}
		if len(spans) > 0 {
			spans = append(spans, span{text: "\n"})
		}
		switch {
		case b.kind == item && b.number > 0:
			spans = append(spans, span{text: strconv.Itoa(b.number) + ". "})
		case b.kind == item:
			spans = append(spans, span{text: "• "})
		case b.kind == codeBlock:
			b.spans = styled(b.spans, code)
		}
		spans = append(spans, b.spans...)
	}
	if len(spans) == 0 {
		return nil
	}
	return []block{{kind: quote, spans: spans}}
}
