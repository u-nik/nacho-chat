package clienterrors

import (
	"encoding/json"
	"mime"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// The types with which browsers send violations of a content security policy: the one of the Reporting API (report-to)
// and the older one (report-uri).
const (
	reportsType = "application/reports+json"
	legacyType  = "application/csp-report"
)

// maxViolations bounds what one request brings; a browser collects its reports for up to a minute.
const maxViolations = 10

// Violation is a violation of the content security policy, reduced to the directive and what it blocked: a keyword
// such as inline, self for the application's own origin, a scheme, or another origin without path. The address of the
// page, the source with its line and the sample stay out.
type Violation struct {
	Directive string
	Blocked   string
}

var (
	directiveForm = regexp.MustCompile(`^[a-z-]{1,40}$`)
	hostForm      = regexp.MustCompile(`^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$`)
)

// violationKeywords are what a browser names as blocked instead of an address, and the schemes it names alone.
var violationKeywords = []string{
	"inline", "eval", "wasm-eval", "trusted-types-policy", "trusted-types-sink", "self",
	"about", "blob", "data", "file", "filesystem", "javascript", "mediastream",
}

// blockedElsewhere stands for what a browser names in none of the known forms.
const blockedElsewhere = "other"

type violationBody struct {
	Directive  string `json:"effectiveDirective"`
	BlockedURL string `json:"blockedURL"`
	SourceFile string `json:"sourceFile"`
}

type legacyBody struct {
	Directive string `json:"effective-directive"`
	// Violated is all that older browsers name: the directive with its sources, as the policy has it.
	Violated   string `json:"violated-directive"`
	BlockedURI string `json:"blocked-uri"`
	SourceFile string `json:"source-file"`
}

// sentReport is what a browser sends for a violation: a report of the Reporting API, or the older object.
type sentReport struct {
	Type   string          `json:"type"`
	Body   json.RawMessage `json:"body"`
	Legacy *legacyBody     `json:"csp-report"`
}

// violation is the body of the report in the form of the Reporting API; ok is false for a report of another kind.
func (r sentReport) violation() (body violationBody, ok bool) {
	if r.Legacy == nil {
		return body, r.Type == "csp-violation" && json.Unmarshal(r.Body, &body) == nil
	}
	directive := r.Legacy.Directive
	if directive == "" {
		directive, _, _ = strings.Cut(r.Legacy.Violated, " ")
	}
	return violationBody{Directive: directive, BlockedURL: r.Legacy.BlockedURI, SourceFile: r.Legacy.SourceFile}, true
}

// ReadViolations takes the violations out of a request of a browser: contentType is its header, own are the origins of
// the application. Each stands in the result once, however often the page met it. Unlike a report of the client, the
// form belongs to the browsers and grows with them: what is not read here is passed over. ErrForm means a body in no
// known form, or one without any violation that could be read.
func ReadViolations(contentType string, raw []byte, own []string) ([]Violation, error) {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil || (mediaType != reportsType && mediaType != legacyType) {
		return nil, ErrForm
	}
	// The type does not tell the form: WebKit sends a single report of the Reporting API with the older type.
	var reports []sentReport
	if json.Unmarshal(raw, &reports) != nil {
		var single sentReport
		if json.Unmarshal(raw, &single) != nil {
			return nil, ErrForm
		}
		reports = []sentReport{single}
	}

	var violations []Violation
	read := false
	for _, report := range reports {
		body, ok := report.violation()
		if !ok || !directiveForm.MatchString(body.Directive) {
			continue
		}
		read = true
		// What an extension puts into the page is no error of the client.
		if ofExtension(body.BlockedURL) || ofExtension(body.SourceFile) {
			continue
		}
		violation := Violation{Directive: body.Directive, Blocked: blocked(body.BlockedURL, own)}
		if len(violations) < maxViolations && !slices.Contains(violations, violation) {
			violations = append(violations, violation)
		}
	}
	if !read {
		return nil, ErrForm
	}
	return violations, nil
}

// blocked reduces what a browser names as blocked to a keyword, a scheme or an origin.
func blocked(address string, own []string) string {
	keyword := strings.ToLower(address)
	if scheme, _, found := strings.Cut(keyword, ":"); found {
		keyword = scheme
	}
	if slices.Contains(violationKeywords, keyword) {
		return keyword
	}
	parsed, err := url.Parse(address)
	if err != nil {
		return blockedElsewhere
	}
	host := strings.ToLower(parsed.Host)
	switch parsed.Scheme {
	case "http", "https", "ws", "wss":
	default:
		return blockedElsewhere
	}
	if !hostForm.MatchString(host) {
		return blockedElsewhere
	}
	// The WebSocket of the application is on its own host as well.
	page := strings.Replace(parsed.Scheme, "ws", "http", 1) + "://"
	// WebKit names the port of the scheme too.
	if page == "https://" {
		host = strings.TrimSuffix(host, ":443")
	} else {
		host = strings.TrimSuffix(host, ":80")
	}
	page += host
	if slices.Contains(own, page) {
		return "self"
	}
	return parsed.Scheme + "://" + host
}

// ofExtension tells the address of a browser extension, whole or cut to its scheme; Safari masks it.
func ofExtension(address string) bool {
	scheme, _, _ := strings.Cut(strings.ToLower(address), ":")
	return strings.HasSuffix(scheme, "-extension") || scheme == "webkit-masked-url"
}
