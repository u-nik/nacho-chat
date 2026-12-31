package mail

import (
	"bytes"
	"html/template"
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

// Letter is what an e-mail of the application says, apart from how it looks. The plain text and the HTML
// of a message are two renderings of the same letter, so that neither says more than the other.
type Letter struct {
	// Language is the language the letter is written in, as BCP 47 names it ("de", "zh-Hant").
	Language string
	Subject  string
	Greeting string
	// Paragraphs stand above the action, List below them as short lines of their own.
	Paragraphs []string
	List       []string
	// Action is the one link the letter is about, nil for a letter without one.
	Action *Action
	// Notes stand below the action, in smaller type: how long a link is valid, why somebody gets the letter.
	Notes []string
}

// Action is a link with the words that say where it leads.
type Action struct {
	Label string
	URL   string
}

// The colours are the light theme of the web client (apps/web/DESIGN.md) as fixed values: an e-mail
// knows no custom properties. Nothing is loaded from anywhere: no image, no font, no counting pixel.
var letterHTML = template.Must(template.New("letter").Parse(`<!doctype html>
<html lang="{{.Language}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Subject}}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#fcfaf6;color:#261d16;font-family:-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:24px;">
<div style="max-width:560px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #dedad2;border-radius:14px;">
<p style="margin:0 0 24px;font-size:20px;line-height:28px;font-weight:700;">Nacho</p>
<p style="margin:0 0 16px;">{{.Greeting}}</p>
{{range .Paragraphs}}<p style="margin:0 0 16px;">{{.}}</p>
{{end}}{{if .List}}<ul style="margin:0 0 16px;padding:0 0 0 20px;">
{{range .List}}<li style="margin:0 0 4px;">{{.}}</li>
{{end}}</ul>
{{end}}{{with .Action}}<p style="margin:24px 0 8px;"><a href="{{.URL}}" style="display:inline-block;padding:10px 20px;background:#f4af2d;color:#321c04;border-radius:8px;font-weight:600;text-decoration:none;">{{.Label}}</a></p>
<p style="margin:0 0 24px;font-size:13px;line-height:18px;color:#665c52;word-break:break-all;">{{.URL}}</p>
{{end}}{{range .Notes}}<p style="margin:0 0 12px;font-size:13px;line-height:18px;color:#665c52;">{{.}}</p>
{{end}}</div>
</body>
</html>
`))

// text renders the letter as plain text: every block a paragraph of its own, the link written out.
func (l Letter) text() string {
	blocks := append([]string{l.Greeting}, l.Paragraphs...)
	if len(l.List) > 0 {
		lines := make([]string, 0, len(l.List))
		for _, line := range l.List {
			lines = append(lines, "– "+line)
		}
		blocks = append(blocks, strings.Join(lines, "\n"))
	}
	if l.Action != nil {
		blocks = append(blocks, locale.In(l.Language).Say("letters.link", "label", l.Action.Label)+"\n"+l.Action.URL)
	}
	blocks = append(blocks, l.Notes...)
	return strings.Join(blocks, "\n\n") + "\n"
}

// Message returns the letter as a message to one address, as text and as HTML.
func (l Letter) Message(to string) Message {
	message := Message{To: to, Subject: l.Subject, Body: l.text()}
	var page bytes.Buffer
	// The template is fixed and a letter holds nothing but text, so this fails for no letter there is.
	// Should it ever, the text alone still says everything.
	if err := letterHTML.Execute(&page, l); err == nil {
		message.HTML = page.String()
	}
	return message
}
