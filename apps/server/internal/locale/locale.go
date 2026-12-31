// Package locale decides in which language the server writes to somebody, and holds what it says in each: e-mails,
// notifications and the answers of commands. Everything else on screen is translated by the web client.
package locale

import (
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/language"
)

const (
	German  = "de"
	English = "en"
	French  = "fr"
	// Fallback is used where nothing says which language somebody reads, and for a text that a language lacks.
	Fallback = English

	// Auto is the setting of an account that follows the browser.
	Auto = "auto"
)

// Languages are the languages an account can choose and a browser is matched with (docs/specification.md 3.16). A further
// one is an entry here, in the API description (Locale) and in the web client (src/lib/locale.ts), which tests hold
// together, and its file in messages/.
var Languages = []string{English, German, French}

// offer is a language to choose from, with what a request is compared with.
type offer struct {
	name   string
	base   language.Base
	script language.Script
	region language.Region
}

var offered = offers(Languages)

func offers(names []string) []offer {
	all := make([]offer, 0, len(names))
	for _, name := range names {
		tag := language.MustParse(name)
		base, _ := tag.Base()
		script, _ := tag.Script()
		region, _ := tag.Region()
		all = append(all, offer{name: name, base: base, script: script, region: region})
	}
	return all
}

// maxTagLength is how long the name of a language may be; the longest that BCP 47 expects have 35 characters.
const maxTagLength = 35

// match finds a language by its BCP 47 name: one that is written the same way (zh-TW reads zh-Hant, not zh-Hans), and
// among several that of the same region first (pt-PT reads pt-BR only where there is no pt-PT). The web client does the
// same (src/lib/locale.ts), against the same examples (testdata/languages.json).
func match(among []offer, wanted string) (string, bool) {
	if len(wanted) > maxTagLength {
		return "", false
	}
	// What cannot be read of a name is left out of the tag, down to the undetermined language.
	tag, _ := language.Parse(strings.TrimSpace(wanted))
	if tag.IsRoot() {
		return "", false
	}
	base, _ := tag.Base()
	script, _ := tag.Script()
	region, _ := tag.Region()
	found := ""
	for _, one := range among {
		if one.base != base || one.script != script {
			continue
		}
		if one.region == region {
			return one.name, true
		}
		if found == "" {
			found = one.name
		}
	}
	return found, found != ""
}

// maxPreferences bounds how much of a header is looked at; browsers send a handful of entries.
const maxPreferences = 16

// FromAcceptLanguage returns the language a browser prefers among those the server has, Fallback when it names none.
func FromAcceptLanguage(header string) string {
	return preferred(offered, header)
}

func preferred(among []offer, header string) string {
	found, best := Fallback, 0.0
	seen := 0
	for part := range strings.SplitSeq(header, ",") {
		if seen++; seen > maxPreferences {
			break
		}
		tag, params, _ := strings.Cut(part, ";")
		quality := 1.0
		if value, given := strings.CutPrefix(strings.TrimSpace(params), "q="); given {
			parsed, err := strconv.ParseFloat(value, 64)
			if err != nil || !(parsed >= 0 && parsed <= 1) {
				continue
			}
			quality = parsed
		}
		// Of two the browser likes equally, the first counts.
		if quality <= best {
			continue
		}
		if name, ok := match(among, tag); ok {
			found, best = name, quality
		}
	}
	return found
}

// IsSetting reports whether an account can have this as its language.
func IsSetting(value string) bool {
	return value == Auto || slices.Contains(Languages, value)
}

// Resolve returns the language for somebody whose account says setting. With "auto", without an account, or with a
// language that only another release knows, that of the request that caused the message decides; hint carries it.
func Resolve(setting, hint string) string {
	for _, wanted := range []string{setting, hint} {
		if name, ok := match(offered, wanted); ok {
			return name
		}
	}
	return Fallback
}
