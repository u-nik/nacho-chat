// Package locale decides in which language the server writes to somebody. The server writes little, only
// e-mails; everything on screen is translated by the web client.
package locale

import (
	"sort"
	"strconv"
	"strings"
)

// The languages the application speaks (docs/spezifikation.md 3.16).
const (
	German  = "de"
	English = "en"
	// Fallback is used where nothing says which language somebody reads.
	Fallback = English

	// Auto is the setting of an account that follows the browser.
	Auto = "auto"
)

func supported(tag string) (string, bool) {
	primary, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(tag)), "-")
	switch primary {
	case German, English:
		return primary, true
	default:
		return "", false
	}
}

// maxPreferences bounds how much of a header is looked at; browsers send a handful of entries.
const maxPreferences = 16

// FromAcceptLanguage returns the supported language a browser prefers, Fallback when it names none.
func FromAcceptLanguage(header string) string {
	type preference struct {
		language string
		quality  float64
	}
	var preferences []preference
	for i, part := range strings.Split(header, ",") {
		if i == maxPreferences {
			break
		}
		tag, params, _ := strings.Cut(part, ";")
		language, ok := supported(tag)
		if !ok {
			continue
		}
		quality := 1.0
		if value, found := strings.CutPrefix(strings.TrimSpace(params), "q="); found {
			parsed, err := strconv.ParseFloat(value, 64)
			if err != nil || parsed < 0 || parsed > 1 {
				continue
			}
			quality = parsed
		}
		if quality == 0 {
			continue
		}
		preferences = append(preferences, preference{language, quality})
	}
	if len(preferences) == 0 {
		return Fallback
	}
	sort.SliceStable(preferences, func(i, j int) bool { return preferences[i].quality > preferences[j].quality })
	return preferences[0].language
}

// Resolve returns the language for somebody whose account says setting. With "auto", or without an
// account, the language of the request that caused the message decides; hint carries it.
func Resolve(setting, hint string) string {
	if language, ok := supported(setting); ok {
		return language
	}
	if language, ok := supported(hint); ok {
		return language
	}
	return Fallback
}
