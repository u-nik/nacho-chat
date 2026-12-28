package locale

import (
	"embed"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/language"
)

// What the server writes itself (e-mails, notifications, the answers of commands) stands in messages/<language>.json, in
// the format of the web client's texts. English is the source, and what a language lacks is said in English. That every
// file is right, and that the code names only texts there are and gives them what they take, is what tests are for
// (catalog_test.go, uses_test.go): here nothing fails any more.

//go:embed messages/*.json
var files embed.FS

var catalogs = mustRead(files, Languages)

// text is a message with the rules it is written by: a text that a language lacks keeps the numbers and plural forms of
// English.
type text struct {
	elements []element
	rules    *rules
}

// Texts are the texts of a language.
type Texts struct {
	language string
	byKey    map[string]text
}

// In returns the texts in a language, the English ones for one the server does not have.
func In(name string) Texts {
	if texts, ok := catalogs[name]; ok {
		return texts
	}
	return catalogs[Fallback]
}

// Language is the language of the texts.
func (t Texts) Language() string { return t.language }

// Say returns the text with this key. After it come the arguments of the message, each a name and a value: a text, a
// number (int, int32, int64), or what selects a case, a text or a bool (true is the case "yes").
//
// The key is a constant, so that a test finds it (uses_test.go).
func (t Texts) Say(key string, args ...any) string {
	values := make(map[string]any, len(args)/2)
	for pair := range slices.Chunk(args, 2) {
		values[pair[0].(string)] = pair[1]
	}
	said, ok := t.byKey[key]
	if !ok {
		return key
	}
	var out strings.Builder
	said.rules.write(&out, said.elements, values, 0)
	return out.String()
}

// Day writes a day, in UTC for everybody: a deadline is days away, and the hour would only add a time zone to explain.
func (t Texts) Day(at time.Time) string {
	at = at.UTC()
	return t.Say("dates.day", "day", at.Day(), "month", nameOfMonth(at), "year", at.Format("2006"))
}

// Moment writes a weekday, a day and a time, on the clocks that at carries.
func (t Texts) Moment(at time.Time) string {
	return t.Say("dates.moment",
		"weekday", strings.ToLower(at.Weekday().String()), "day", at.Day(), "month", nameOfMonth(at), "time", at.Format("15:04"))
}

// nameOfMonth is what the messages call a month: january.
func nameOfMonth(at time.Time) string { return strings.ToLower(at.Month().String()) }

// mustRead reads the texts of the languages. What it stumbles over is something the tests let nobody merge.
func mustRead(files embed.FS, languages []string) map[string]Texts {
	read := func(name string) Texts {
		report := func(key, problem string) { panic("locale: " + name + ".json: " + key + " " + problem) }
		raw, err := files.ReadFile("messages/" + name + ".json")
		if err != nil {
			panic("locale: " + err.Error())
		}
		return textsOf(name, raw, report)
	}
	source := read(Fallback)
	all := map[string]Texts{Fallback: source}
	for _, name := range languages {
		if name != Fallback {
			all[name] = read(name).over(source)
		}
	}
	return all
}

// textsOf reads the texts of a file by their path, "digest.lines.mention". An empty one is none.
func textsOf(name string, raw []byte, report func(key, problem string)) Texts {
	own := rulesOf(language.MustParse(name))
	texts := Texts{language: name, byKey: map[string]text{}}
	for key, message := range flatten(raw, report) {
		if message == "" {
			continue
		}
		elements, err := parse(message)
		if err != nil {
			report(key, notValid(err))
			continue
		}
		texts.byKey[key] = text{elements: elements, rules: own}
	}
	return texts
}

func notValid(err error) string { return "is no valid ICU message (" + err.Error() + ")" }

// over completes the texts with those of the source.
func (t Texts) over(source Texts) Texts {
	all := maps.Clone(source.byKey)
	for key := range all {
		if own, ok := t.byKey[key]; ok {
			all[key] = own
		}
	}
	return Texts{language: t.language, byKey: all}
}

// name is what keys, placeholders and cases are called. A translation tool takes a dot as a level.
var name = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]*$`)

// flatten returns the texts of a file by their path.
func flatten(raw []byte, report func(key, problem string)) map[string]string {
	texts := map[string]string{}
	var walk func(path string, node any)
	walk = func(path string, node any) {
		switch value := node.(type) {
		case string:
			texts[path] = value
		case map[string]any:
			for key, inner := range value {
				own := strings.TrimPrefix(path+"."+key, ".")
				if !name.MatchString(key) {
					report(own, "has a key with something else than letters, digits and underscores")
					continue
				}
				walk(own, inner)
			}
		default:
			report(path, "is neither a text nor a group of texts")
		}
	}
	var tree any
	if err := json.Unmarshal(raw, &tree); err != nil {
		report("", "is no valid JSON: "+err.Error())
		return texts
	}
	walk("", tree)
	return texts
}
