package clienterrors

import (
	"regexp"
	"strings"
)

// browsers are told apart by what each adds to the header User-Agent, the special ones first: nearly all of them also
// claim to be Chrome, and all of those to be Safari.
var browsers = []struct {
	family  string
	version *regexp.Regexp
}{
	{"edge", regexp.MustCompile(`\bEdg[A-Za-z]{0,3}/([0-9]{1,4})`)},
	{"opera", regexp.MustCompile(`\bOPR/([0-9]{1,4})`)},
	{"samsung", regexp.MustCompile(`\bSamsungBrowser/([0-9]{1,4})`)},
	{"firefox", regexp.MustCompile(`\bFirefox/([0-9]{1,4})`)},
	{"chrome", regexp.MustCompile(`Chrome/([0-9]{1,4})`)},
	{"safari", regexp.MustCompile(`\bVersion/([0-9]{1,4})[0-9.]* (?:Mobile/[A-Za-z0-9]+ )?Safari/`)},
	// A window of the system's WebKit in another program, such as the desktop app on macOS and Linux.
	{"webkit", regexp.MustCompile(`\bAppleWebKit/([0-9]{1,4})`)},
}

var iOSVersion = regexp.MustCompile(`\bOS ([0-9]{1,4})_`)

// Browser reduces the header User-Agent to the family of the browser and its major version, such as "firefox 140", or
// "other": the rest of the header narrows a device down and helps with no error.
func Browser(userAgent string) string {
	if strings.Contains(userAgent, "iPhone") || strings.Contains(userAgent, "iPad") {
		// Every browser there runs on the system's engine, whatever it calls itself.
		if match := iOSVersion.FindStringSubmatch(userAgent); match != nil {
			return "ios " + match[1]
		}
		return "ios"
	}
	for _, browser := range browsers {
		if match := browser.version.FindStringSubmatch(userAgent); match != nil {
			return browser.family + " " + match[1]
		}
	}
	return "other"
}
