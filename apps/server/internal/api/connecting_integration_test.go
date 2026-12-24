//go:build integration

package api_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"html"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// How an application is connected (docs/specification.md 3.30, 5.3): the OAuth 2.1 exchange through HTTP, as an
// application and a browser go through it.

// namedApplication is the application the installation of a test names itself.
var namedApplication = auth.Application{
	ClientID: "intranet-assistant", Name: "Intranet assistant", RedirectURIs: []string{"http://127.0.0.1/callback"},
}

// assistant is the address of the document of an application, assistantBack where its browser goes back to.
const (
	assistant     = "https://assistant.example/oauth/client-metadata"
	assistantBack = "https://assistant.example/back"
	verifier      = "a-verifier-of-at-least-forty-three-characters-0123456789"
)

// applicationDocuments are the documents applications publish about themselves. The guard of outbound calls has tests
// of its own (internal/outbound); an address missing here answers as one that leads nowhere.
type applicationDocuments struct {
	mu    sync.Mutex
	at    map[string]string
	asked int
}

func (d *applicationDocuments) put(address, document string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.at == nil {
		d.at = map[string]string{}
	}
	d.at[address] = document
}

func (d *applicationDocuments) calls() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.asked
}

func (d *applicationDocuments) Get(_ context.Context, request outbound.Request) (outbound.Answer, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.asked++
	document, ok := d.at[request.URL.String()]
	if !ok {
		return outbound.Answer{}, &outbound.StatusError{Status: http.StatusNotFound}
	}
	return outbound.Answer{Body: []byte(document), MediaType: "application/json"}, nil
}

func (a *app) publishAssistant() {
	a.applications.put(assistant, `{"client_id":"`+assistant+`","client_name":"Assistant","redirect_uris":["`+assistantBack+`","http://localhost/callback"],"token_endpoint_auth_method":"none"}`)
}

func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// asking is what an application sends the browser to the server with; changed replaces or, with nil, removes some.
func (a *app) asking(changed map[string]any) string {
	query := url.Values{
		"client_id": {assistant}, "redirect_uri": {assistantBack}, "response_type": {"code"}, "state": {"state-1"},
		"code_challenge": {challengeOf(verifier)}, "code_challenge_method": {"S256"}, "resource": {a.origin + "/mcp"},
		"scope": {"spaces:read messages:read"},
	}
	for name, value := range changed {
		switch value := value.(type) {
		case nil:
			query.Del(name)
		case string:
			query.Set(name, value)
		case []string:
			query[name] = value
		}
	}
	return "/auth/authorize?" + query.Encode()
}

// openToApps opens or closes a Space to connected applications, as its setting does.
func (a *app) openToApps(t *testing.T, space openapi.Space, open bool) {
	t.Helper()
	a.sql(t, "update spaces set members_may_connect_apps = $2 where id = $1", space.Id, open)
}

// leadsTo returns the query of the page an answer leads to.
func leadsTo(t *testing.T, got answer, page string) url.Values {
	t.Helper()
	address, err := url.Parse(got.header.Get("Location"))
	if err != nil || got.status != http.StatusSeeOther || address.Path != page || address.Host != "" {
		t.Fatalf("status %d, Location %q; want %s", got.status, got.header.Get("Location"), page)
	}
	return address.Query()
}

const askingPage = "/connect-application"

// requested sends the browser of who to the server as an application does, and returns the request the page then holds.
func (a *app) requested(t *testing.T, who *person, changed map[string]any) string {
	t.Helper()
	query := leadsTo(t, a.do(t, who.client, http.MethodGet, a.asking(changed), nil), askingPage)
	if query.Get("request") == "" {
		t.Fatalf("the page holds %v", query)
	}
	return query.Get("request")
}

func (a *app) decide(t *testing.T, who *person, form url.Values) answer {
	t.Helper()
	header := map[string]string{"Origin": a.origin, "Sec-Fetch-Dest": "document", "Content-Type": "application/x-www-form-urlencoded"}
	return a.request(t, who.client, http.MethodPost, "/auth/authorize/confirm", header, strings.NewReader(form.Encode()))
}

// allowing is the form of the page once the person allows the application in spaces.
func allowing(who *person, request string, write bool, spaces ...openapi.Space) url.Values {
	form := url.Values{"request": {request}, "account": {who.id.String()}, "decision": {"allow"}}
	for _, space := range spaces {
		form.Add("space", space.Id.String())
	}
	if write {
		form.Set("write", "true")
	}
	return form
}

var goesOn = regexp.MustCompile(`<meta http-equiv="refresh" content="0; url=([^"]*)">`)

// back returns what the browser brings back to the application: the page it gets goes on there at once.
func back(t *testing.T, got answer, to string) url.Values {
	t.Helper()
	found := goesOn.FindSubmatch(got.body)
	if got.status != http.StatusOK || found == nil {
		t.Fatalf("status %d, Location %q, %s", got.status, got.header.Get("Location"), got.body)
	}
	address, err := url.Parse(html.UnescapeString(string(found[1])))
	if err != nil {
		t.Fatal(err)
	}
	query := address.Query()
	address.RawQuery = ""
	if address.String() != to {
		t.Fatalf("the browser goes to %q, want %q", address, to)
	}
	return query
}

// allowed lets the assistant into spaces and returns the code it gets.
func (a *app) allowed(t *testing.T, who *person, write bool, spaces ...openapi.Space) string {
	t.Helper()
	a.publishAssistant()
	query := back(t, a.decide(t, who, allowing(who, a.requested(t, who, nil), write, spaces...)), assistantBack)
	if query.Get("code") == "" || query.Get("state") != "state-1" || query.Get("iss") != a.origin || query.Has("error") {
		t.Fatalf("the application gets %v", query)
	}
	return query.Get("code")
}

type tokenAnswer struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
	Error        string `json:"error"`
	Description  string `json:"error_description"`
}

// exchange sends a form to the token endpoint, as an application does: without a cookie.
func (a *app) exchange(t *testing.T, form url.Values) (answer, tokenAnswer) {
	t.Helper()
	got := a.request(t, a.script(), http.MethodPost, "/auth/token", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(form.Encode()))
	var tokens tokenAnswer
	if err := json.Unmarshal(got.body, &tokens); err != nil {
		t.Fatalf("token endpoint: %d %q", got.status, got.body)
	}
	if got.header.Get("Cache-Control") != "no-store" {
		t.Errorf("an answer of the token endpoint may be kept: %q", got.header.Get("Cache-Control"))
	}
	return got, tokens
}

func (a *app) codeForm(code string, changed map[string]string) url.Values {
	form := url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "client_id": {assistant}, "redirect_uri": {assistantBack},
		"code_verifier": {verifier}, "resource": {a.origin + "/mcp"},
	}
	for name, value := range changed {
		form.Set(name, value)
	}
	return form
}

func refreshForm(token string) url.Values {
	return url.Values{"grant_type": {"refresh_token"}, "refresh_token": {token}, "client_id": {assistant}}
}

// connected connects the assistant and returns its tokens.
func (a *app) connected(t *testing.T, who *person, write bool, spaces ...openapi.Space) tokenAnswer {
	t.Helper()
	got, tokens := a.exchange(t, a.codeForm(a.allowed(t, who, write, spaces...), nil))
	if got.status != http.StatusOK || tokens.AccessToken == "" || tokens.RefreshToken == "" {
		t.Fatalf("exchange: %d %s", got.status, got.body)
	}
	return tokens
}

func (a *app) connections(t *testing.T) int {
	t.Helper()
	return a.count(t, "select count(*) from app_connections")
}

// refused fails unless the token endpoint refused with the error of OAuth.
func refused(t *testing.T, what string, got answer, tokens tokenAnswer, want string) {
	t.Helper()
	if got.status != http.StatusBadRequest || tokens.Error != want || tokens.AccessToken != "" || tokens.RefreshToken != "" {
		t.Errorf("%s: %d %s, want %s", what, got.status, got.body, want)
	}
}

func TestApplicationsReadHowToConnect(t *testing.T) {
	a := newApp(t)
	for _, path := range []string{"/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"} {
		var resource struct {
			Resource string   `json:"resource"`
			Servers  []string `json:"authorization_servers"`
			Scopes   []string `json:"scopes_supported"`
		}
		got := a.do(t, a.script(), http.MethodGet, path, nil)
		if got.status != http.StatusOK || json.Unmarshal(got.body, &resource) != nil || resource.Resource != a.origin+"/mcp" ||
			!slices.Equal(resource.Servers, []string{a.origin}) || !slices.Equal(resource.Scopes, auth.ConnectionScopes()) {
			t.Errorf("%s: %d %s", path, got.status, got.body)
		}
	}
	got := a.do(t, a.script(), http.MethodGet, "/.well-known/oauth-authorization-server", nil)
	var server map[string]any
	if got.status != http.StatusOK || json.Unmarshal(got.body, &server) != nil {
		t.Fatalf("server: %d %s", got.status, got.body)
	}
	for name, want := range map[string]any{
		"issuer": a.origin, "authorization_endpoint": a.origin + "/auth/authorize", "token_endpoint": a.origin + "/auth/token",
		"client_id_metadata_document_supported": true, "authorization_response_iss_parameter_supported": true,
	} {
		if server[name] != want {
			t.Errorf("%s = %v, want %v", name, server[name], want)
		}
	}
	if _, offered := server["registration_endpoint"]; offered {
		t.Error("applications may register themselves")
	}
}

func TestAPersonConnectsAnApplicationInTheSpacesTheyChoose(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, beta, closed, visited := a.space(t, ada, "acme"), a.space(t, ada, "beta"), a.space(t, ada, "closed"), a.space(t, bob, "visited")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	a.openToApps(t, visited, true)
	member := a.join(t, bob, visited, ada, "member")
	a.sql(t, "update memberships set role = 'guest' where id = $1", member.Id)
	a.publishAssistant()

	// Without a session, the person signs in first, and nobody has the server call an address before that.
	stranger := a.browser(t)
	started := a.do(t, stranger, http.MethodGet, a.asking(nil), nil)
	if started.status != http.StatusSeeOther || a.applications.calls() != 0 {
		t.Fatalf("without a session: %d to %q, %d calls", started.status, started.header.Get("Location"), a.applications.calls())
	}
	signIn, err := url.Parse(started.header.Get("Location"))
	if err != nil || !strings.HasPrefix(signIn.Query().Get("returnTo"), askingPage+"?continue=") {
		t.Fatalf("the sign-in leads back to %q", started.header.Get("Location"))
	}
	kept, err := url.Parse(signIn.Query().Get("returnTo"))
	if err != nil {
		t.Fatal(err)
	}
	// Signed in, the page goes on with what the application sent.
	resumed := leadsTo(t, a.do(t, ada.client, http.MethodGet, "/auth/authorize?"+kept.RawQuery, nil), askingPage)
	sealed := resumed.Get("request")
	page := into[openapi.ApplicationRequest](t, a.call(t, ada, http.MethodGet, "/api/v1/account/application-request?request="+url.QueryEscape(sealed), nil), http.StatusOK)
	if page.Application.Name != "Assistant" || page.Application.Host == nil || *page.Application.Host != "assistant.example" ||
		page.ReturnHost != "assistant.example" || page.ReturnsToDevice || page.Confirmation != openapi.ApplicationRequestConfirmation("none") {
		t.Errorf("the page shows %+v", page)
	}
	access := map[string]openapi.ApplicationRequestSpaceAccess{}
	for _, space := range page.Spaces {
		access[space.Name] = space.Access
	}
	want := map[string]openapi.ApplicationRequestSpaceAccess{
		"Acme": openapi.ApplicationAccessOpen, "Beta": openapi.ApplicationAccessOpen,
		"Closed": openapi.ApplicationAccessClosed, "Visited": openapi.ApplicationAccessGuest,
	}
	if !maps.Equal(access, want) {
		t.Errorf("spaces on the page: %v, want %v", access, want)
	}

	// A Space that is closed, one the person is a guest in, one of somebody else, none at all: nothing is allowed, not
	// even for the open Space next to it, because the person decided on what they saw.
	for name, form := range map[string]url.Values{
		"none":          allowing(ada, sealed, false),
		"closed":        allowing(ada, sealed, false, acme, closed),
		"as a guest":    allowing(ada, sealed, false, acme, visited),
		"somebody else": allowing(ada, sealed, false, acme, openapi.Space{Id: uuid.New()}),
	} {
		again := leadsTo(t, a.decide(t, ada, form), askingPage)
		if again.Get("problem") != "spaces" || again.Get("request") != sealed {
			t.Errorf("%s: the page says %v", name, again)
		}
	}
	unreadable := allowing(ada, sealed, false, acme)
	unreadable.Add("space", "beta")
	if again := leadsTo(t, a.decide(t, ada, unreadable), askingPage); again.Get("problem") != "spaces" {
		t.Errorf("a choice that cannot be read: %v", again)
	}
	if n := a.count(t, "select count(*) from app_connection_codes"); n != 0 {
		t.Fatalf("%d codes without a decision", n)
	}

	query := back(t, a.decide(t, ada, allowing(ada, sealed, true, acme)), assistantBack)
	got, tokens := a.exchange(t, a.codeForm(query.Get("code"), nil))
	if got.status != http.StatusOK || tokens.TokenType != "Bearer" || tokens.ExpiresIn != 3600 || tokens.Scope != strings.Join(auth.ConnectionScopes(), " ") ||
		!strings.HasPrefix(tokens.AccessToken, "nacho_mcp_") || !strings.HasPrefix(tokens.RefreshToken, "nacho_mcp_") {
		t.Fatalf("exchange: %d %s", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from app_connection_spaces where space_id = $1", acme.Id); n != 1 {
		t.Errorf("%d connections reach the Space chosen", n)
	}
	if n := a.count(t, "select count(*) from app_connection_spaces"); n != 1 {
		t.Errorf("the connection reaches %d Spaces, want 1", n)
	}
	// Nothing that lets anybody in is stored as it is.
	for _, secret := range []string{query.Get("code"), tokens.AccessToken, tokens.RefreshToken} {
		raw := strings.TrimPrefix(secret, "nacho_mcp_")
		for _, table := range []string{"app_connections", "app_connection_codes", "app_connection_tokens", "audit_events"} {
			if n := a.count(t, "select count(*) from "+table+" x where x::text like '%' || $1 || '%'", raw); n != 0 {
				t.Errorf("%s holds a secret", table)
			}
		}
	}
	created := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "connection.created")
	if created.Actor == nil || created.Data["application"] != "Assistant" || created.Data["host"] != "assistant.example" || created.Data["write"] != true {
		t.Errorf("audit log of the Space chosen: %+v", created)
	}
	if actions := a.auditActions(t, ada, beta, ""); slices.Contains(actions, "connection.created") {
		t.Error("a Space not chosen notes the connection")
	}
}

// Saying no leads back to the application, with nothing in hand.
func TestAPersonRefusesAnApplication(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.publishAssistant()
	form := allowing(ada, a.requested(t, ada, map[string]any{"redirect_uri": "http://localhost:52011/callback"}), true, acme)
	form.Set("decision", "deny")
	query := back(t, a.decide(t, ada, form), "http://localhost:52011/callback")
	if query.Get("error") != "access_denied" || query.Get("state") != "state-1" || query.Get("iss") != a.origin || query.Has("code") {
		t.Errorf("the application gets %v", query)
	}
	if n := a.count(t, "select count(*) from app_connection_codes"); n != 0 {
		t.Errorf("%d codes after a no", n)
	}
}

// Whatever is wrong with a request, the page says it; nobody is led to an address nobody checked.
func TestARequestThatIsWrongLeadsNowhereElse(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	a.publishAssistant()
	a.applications.put("https://impostor.example/client", `{"client_id":"`+assistant+`","client_name":"Assistant","redirect_uris":["https://impostor.example/back"]}`)
	// Sealed with the longest name, a request can outgrow what outlives another sign-in; with a short one it fits.
	wordy, terse := "https://wordy.example/client?"+strings.Repeat("c", 450), "https://terse.example/client?"+strings.Repeat("c", 450)
	a.applications.put(wordy, `{"client_id":"`+wordy+`","client_name":"`+strings.Repeat("🌮", 80)+`","redirect_uris":["`+assistantBack+`"]}`)
	a.applications.put(terse, `{"client_id":"`+terse+`","client_name":"Terse","redirect_uris":["`+assistantBack+`"]}`)
	long := strings.Repeat("s", 540)
	a.requested(t, ada, map[string]any{"client_id": terse, "state": long})
	for name, tc := range map[string]struct {
		changed map[string]any
		problem string
	}{
		"no application":               {map[string]any{"client_id": nil}, "request"},
		"twice":                        {map[string]any{"client_id": []string{assistant, assistant}}, "request"},
		"no challenge":                 {map[string]any{"code_challenge": nil}, "request"},
		"a short challenge":            {map[string]any{"code_challenge": "abc"}, "request"},
		"a plain challenge":            {map[string]any{"code_challenge_method": "plain"}, "request"},
		"a token at once":              {map[string]any{"response_type": "token"}, "request"},
		"no resource":                  {map[string]any{"resource": nil}, "request"},
		"another resource":             {map[string]any{"resource": a.origin + "/api/v1"}, "request"},
		"a long state":                 {map[string]any{"state": strings.Repeat("s", 601)}, "request"},
		"a long name on top":           {map[string]any{"client_id": wordy, "state": long}, "request"},
		"a way back with a script":     {map[string]any{"redirect_uri": "javascript:alert(1)"}, "request"},
		"a way back of somebody else":  {map[string]any{"redirect_uri": "https://evil.example/back"}, "return_address"},
		"a longer way back":            {map[string]any{"redirect_uri": assistantBack + "/more"}, "return_address"},
		"no document at the address":   {map[string]any{"client_id": "https://nowhere.example/client"}, "application"},
		"the document of another":      {map[string]any{"client_id": "https://impostor.example/client", "redirect_uri": "https://impostor.example/back"}, "application"},
		"a name nobody gave":           {map[string]any{"client_id": "somebody"}, "application"},
		"an address inside":            {map[string]any{"client_id": "http://nacho-api.nacho.svc/client"}, "application"},
		"the named one, another place": {map[string]any{"client_id": namedApplication.ClientID}, "return_address"},
	} {
		if query := leadsTo(t, a.do(t, ada.client, http.MethodGet, a.asking(tc.changed), nil), askingPage); query.Get("problem") != tc.problem || query.Has("request") {
			t.Errorf("%s: the page says %v, want %s", name, query, tc.problem)
		}
	}
	for _, made := range []string{"continue=made-up", "continue="} {
		if query := leadsTo(t, a.do(t, ada.client, http.MethodGet, "/auth/authorize?"+made, nil), askingPage); query.Get("problem") == "" {
			t.Errorf("%s: %v", made, query)
		}
	}
	if got := a.call(t, ada, http.MethodGet, "/api/v1/account/application-request?request=made-up", nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a request the server did not seal: %d %s", got.status, got.body)
	}
	// The one the installation names needs no document.
	calls := a.applications.calls()
	a.requested(t, ada, map[string]any{"client_id": namedApplication.ClientID, "redirect_uri": "http://127.0.0.1:52011/callback"})
	if a.applications.calls() != calls {
		t.Error("the server called an address for an application the installation names")
	}
}

// Only the page of the application itself sends a decision, for the person it asked, with the session they have.
func TestADecisionComesFromThePersonWhoWasAsked(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.publishAssistant()
	sealed := a.requested(t, ada, nil)
	form := allowing(ada, sealed, false, acme)

	// Another page, or a script of the installation's own origin, which would read the code in the answer.
	for _, from := range []struct{ origin, dest string }{
		{"https://evil.example", "document"}, {"null", "document"}, {"", "document"},
		{a.origin, "empty"}, {a.origin, "iframe"}, {a.origin, ""},
	} {
		got := a.request(t, ada.client, http.MethodPost, "/auth/authorize/confirm",
			map[string]string{"Origin": from.origin, "Sec-Fetch-Dest": from.dest, "Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(form.Encode()))
		if !got.failed(t, http.StatusForbidden, "origin_rejected") {
			t.Errorf("from %+v: %d %s", from, got.status, got.body)
		}
	}
	// Somebody else signed in in this browser in the meantime.
	if query := leadsTo(t, a.decide(t, bob, form), askingPage); query.Get("problem") != "account" {
		t.Errorf("as somebody else: %v", query)
	}
	if query := leadsTo(t, a.decide(t, &person{client: a.browser(t)}, form), askingPage); query.Get("problem") != "sign_in" {
		t.Errorf("signed out: %v", query)
	}
	// The first character, and to another one: a fixed end could be what the request ends in anyway.
	other := "A"
	if strings.HasPrefix(sealed, other) {
		other = "B"
	}
	altered := allowing(ada, other+sealed[1:], false, acme)
	if query := leadsTo(t, a.decide(t, ada, altered), askingPage); query.Get("problem") != "expired" {
		t.Errorf("an altered request: %v", query)
	}
	// A session of more than ten minutes, of a person who signs in through a provider and has no password here.
	a.sql(t, "update sessions set created_at = now() - interval '11 minutes' where account_id = $1", ada.id)
	page := into[openapi.ApplicationRequest](t, a.call(t, ada, http.MethodGet, "/api/v1/account/application-request?request="+url.QueryEscape(sealed), nil), http.StatusOK)
	if page.Confirmation != openapi.ApplicationRequestConfirmation("sign_in") {
		t.Errorf("the page asks for %q", page.Confirmation)
	}
	query := leadsTo(t, a.decide(t, ada, form), askingPage)
	if query.Get("problem") != "sign_in" || query.Get("request") != sealed || query.Has("spaces") {
		t.Errorf("an old session: %v", query)
	}
	if n := a.count(t, "select count(*) from app_connection_codes"); n != 0 {
		t.Errorf("%d codes", n)
	}
}

// Whoever has no password here confirms by signing in once more. The sign-in then does not send them straight back for
// being signed in, neither on its page nor at the provider, and the new session is recent enough.
func TestSigningInOnceMoreConfirms(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.publishAssistant()
	sealed := a.requested(t, ada, nil)
	page := askingPage + "?" + url.Values{"request": {sealed}}.Encode()
	ways := map[string]string{"the page": "/auth/login", "the provider": auth.ProviderLoginPath + testProvider}
	begin := func(way, returnTo string) string {
		t.Helper()
		got := a.do(t, ada.client, http.MethodGet, ways[way]+"?"+url.Values{"returnTo": {returnTo}}.Encode(), nil)
		if got.status != http.StatusSeeOther {
			t.Fatalf("%s: status %d", way, got.status)
		}
		return got.header.Get("Location")
	}
	// A recent sign-in is enough, and nothing else asks for another one.
	for way := range ways {
		if to := begin(way, page); to != page {
			t.Errorf("%s, right after the sign-in: to %q", way, to)
		}
	}
	a.sql(t, "update sessions set created_at = now() - interval '11 minutes' where account_id = $1", ada.id)
	for way := range ways {
		if to := begin(way, "/s/acme"); to != "/s/acme" {
			t.Errorf("%s, for another page: to %q", way, to)
		}
	}
	if to, err := url.Parse(begin("the page", page)); err != nil || to.Path != "/sign-in" || to.Query().Get("returnTo") != page {
		t.Errorf("the page leads to %q", to)
	}
	if to := begin("the provider", page); !strings.HasPrefix(to, a.idp.AuthURL) {
		t.Fatalf("the provider leads to %q", to)
	}
	a.idp.AddCode("again", authtest.Tokens("kc-ada", ada.email, "refresh-again"))
	got := a.do(t, ada.client, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=again&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if got.status != http.StatusSeeOther || got.header.Get("Location") != page {
		t.Fatalf("back from the provider: %d to %q", got.status, got.header.Get("Location"))
	}
	if n := a.count(t, "select count(*) from sessions where account_id = $1", ada.id); n != 1 {
		t.Errorf("%d sessions, want the new one alone", n)
	}
	if query := back(t, a.decide(t, ada, allowing(ada, sealed, false, acme)), assistantBack); query.Get("code") == "" {
		t.Errorf("the application gets %v", query)
	}
}

func TestACodeHoldsOnceAndForWhomItWasMade(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)

	for name, tc := range map[string]struct {
		changed map[string]string
		want    string
	}{
		"another verifier":     {map[string]string{"code_verifier": strings.Repeat("b", 50)}, "invalid_grant"},
		"no verifier":          {map[string]string{"code_verifier": ""}, "invalid_grant"},
		"another application":  {map[string]string{"client_id": namedApplication.ClientID}, "invalid_grant"},
		"another way back":     {map[string]string{"redirect_uri": "http://localhost/callback"}, "invalid_grant"},
		"another resource":     {map[string]string{"resource": a.origin + "/api/v1"}, "invalid_target"},
		"another kind":         {map[string]string{"grant_type": "client_credentials"}, "unsupported_grant_type"},
		"no kind":              {map[string]string{"grant_type": ""}, "invalid_request"},
		"a code nobody made":   {map[string]string{"code": strings.Repeat("c", 43)}, "invalid_grant"},
		"what no code can be":  {map[string]string{"code": "x"}, "invalid_grant"},
		"without any code":     {map[string]string{"code": ""}, "invalid_grant"},
		"the session's cookie": {map[string]string{"grant_type": "password"}, "unsupported_grant_type"},
	} {
		code := a.allowed(t, ada, false, acme)
		got, tokens := a.exchange(t, a.codeForm(code, tc.changed))
		refused(t, name, got, tokens, tc.want)
	}
	if n := a.connections(t); n != 0 {
		t.Fatalf("%d connections from codes that do not hold", n)
	}

	// The first attempt uses a code up, also one that fails.
	code := a.allowed(t, ada, false, acme)
	a.exchange(t, a.codeForm(code, map[string]string{"code_verifier": strings.Repeat("b", 50)}))
	got, tokens := a.exchange(t, a.codeForm(code, nil))
	refused(t, "after a wrong verifier", got, tokens, "invalid_grant")

	// Two minutes, and not longer.
	a.sql(t, "delete from app_connection_codes")
	code = a.allowed(t, ada, false, acme)
	if n := a.count(t, "select count(*) from app_connection_codes where expires_at between now() + interval '110 seconds' and now() + interval '121 seconds'"); n != 1 {
		t.Errorf("%d codes hold for two minutes", n)
	}
	a.sql(t, "update app_connection_codes set expires_at = now() - interval '1 second'")
	got, tokens = a.exchange(t, a.codeForm(code, nil))
	refused(t, "too late", got, tokens, "invalid_grant")

	// A code that comes back after it made a connection is in two hands: the connection ends.
	code = a.allowed(t, ada, false, acme)
	if got, _ := a.exchange(t, a.codeForm(code, nil)); got.status != http.StatusOK || a.connections(t) != 1 {
		t.Fatalf("exchange: %d %s", got.status, got.body)
	}
	got, tokens = a.exchange(t, a.codeForm(code, nil))
	refused(t, "a second time", got, tokens, "invalid_grant")
	if n := a.connections(t); n != 0 {
		t.Errorf("%d connections after the code came twice", n)
	}
	if ended := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "connection.ended"); ended.Data["reason"] != "reused" || ended.Actor != nil {
		t.Errorf("audit log: %+v", ended)
	}
}

// Several exchanges of one code at the same moment: one connection at most, and since the code came twice, it ends.
func TestACodeHoldsOnceAlsoAtTheSameMoment(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	granted := a.atOnce(t, 4, a.codeForm(a.allowed(t, ada, false, acme), nil))
	if n := a.connections(t); granted != 1 || n != 0 {
		t.Errorf("%d answers with tokens, %d connections; want 1 and 0", granted, n)
	}
}

// atOnce sends the token endpoint a form n times at the same moment and returns how many got tokens.
func (a *app) atOnce(t *testing.T, n int, form url.Values) (granted int) {
	t.Helper()
	statuses := make(chan int, n)
	for range n {
		go func() {
			response, err := a.script().PostForm(a.origin+"/auth/token", form)
			if err != nil {
				statuses <- 0
				return
			}
			_ = response.Body.Close()
			statuses <- response.StatusCode
		}()
	}
	for range n {
		switch status := <-statuses; status {
		case http.StatusOK:
			granted++
		case http.StatusBadRequest:
		default:
			t.Errorf("status %d", status)
		}
	}
	return granted
}

// whileHeld runs request while a transaction of its own holds the account, as a new password or a reset does. Once
// request waits for the account, the transaction does change and ends.
func (a *app) whileHeld(t *testing.T, account uuid.UUID, change string, request func() answer) answer {
	t.Helper()
	ctx := context.Background()
	holder := a.database.Owner(t)
	tx, err := holder.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "select id from accounts where id = $1 for no key update", account); err != nil {
		t.Fatal(err)
	}
	var pid int32
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	done := make(chan answer, 1)
	go func() { done <- request() }()
	eventually(t, "the request waiting for the account", func() bool {
		return a.count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	if _, err := tx.Exec(ctx, change, account); err != nil {
		t.Fatalf("%s: %v", change, err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return <-done
}

// Two confirmations take turns, and codes not exchanged yet count, so that no burst gets past the limit.
func TestAnAccountHasABoundedNumberOfConnections(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.publishAssistant()
	a.sql(t, `insert into app_connections (id, account_id, client_id, application, scopes, code_hash, expires_at)
		select gen_random_uuid(), $1, 'https://assistant.example/client', 'Assistant', '{messages:read}', sha256(n::text::bytea), now() + interval '1 day'
		from generate_series(1, 49) n`, ada.id)
	form := allowing(ada, a.requested(t, ada, nil), false, acme)
	answers := make(chan answer, 3)
	for range cap(answers) {
		go func() { answers <- a.decide(t, ada, form) }()
	}
	var code string
	allowed := 0
	for range cap(answers) {
		got := <-answers
		if got.status == http.StatusOK {
			allowed++
			code = back(t, got, assistantBack).Get("code")
			continue
		}
		if query := leadsTo(t, got, askingPage); query.Get("problem") != "limit" {
			t.Errorf("the page says %v", query)
		}
	}
	if allowed != 1 {
		t.Fatalf("%d of three allowed at once with one connection left", allowed)
	}
	if got, _ := a.exchange(t, a.codeForm(code, nil)); got.status != http.StatusOK || a.connections(t) != 50 {
		t.Errorf("exchange: %d, %d connections", got.status, a.connections(t))
	}
	if query := leadsTo(t, a.decide(t, ada, form), askingPage); query.Get("problem") != "limit" {
		t.Errorf("with all of them: %v", query)
	}
}

// The end of everything comes between the look at a code and its use.
func TestAResetEndsAnExchangeUnderWay(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	form := a.codeForm(a.allowed(t, ada, false, acme), nil)
	got := a.whileHeld(t, ada.id, "select nacho_end_connections($1, null, null, 'security', false)", func() answer {
		return a.request(t, a.script(), http.MethodPost, "/auth/token", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(form.Encode()))
	})
	if !strings.Contains(string(got.body), "invalid_grant") || a.connections(t) != 0 {
		t.Errorf("exchange: %d %s, %d connections", got.status, got.body, a.connections(t))
	}
}

// Whoever leaves a Space, or is removed, takes it out of their connections: an invitation back lets no application in.
func TestLeavingASpaceTakesItOutOfTheConnections(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, beta := a.space(t, ada, "acme"), a.space(t, ada, "beta")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	inAcme, inBeta := a.join(t, ada, acme, bob, "member"), a.join(t, ada, beta, bob, "member")
	tokens := a.connected(t, bob, false, acme, beta)
	a.connected(t, ada, false, acme, beta)
	reached := func(who *person) int {
		t.Helper()
		return a.count(t, "select count(*) from app_connection_spaces where account_id = $1", who.id)
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/members/", inAcme.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: %d %s", got.status, got.body)
	}
	if n := reached(bob); n != 1 {
		t.Errorf("after a removal, %d Spaces, want 1", n)
	}
	if got := a.call(t, bob, http.MethodDelete, spacePath(beta, "/members/", inBeta.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: %d %s", got.status, got.body)
	}
	if n := reached(bob); n != 0 {
		t.Errorf("after leaving, %d Spaces, want none", n)
	}
	a.join(t, ada, acme, bob, "member")
	if n := reached(bob); n != 0 {
		t.Errorf("after coming back, %d Spaces, want none", n)
	}
	if n := reached(ada); n != 2 {
		t.Errorf("the connection of somebody else reaches %d Spaces, want 2", n)
	}
	if got, _ := a.exchange(t, refreshForm(tokens.RefreshToken)); got.status != http.StatusOK {
		t.Errorf("the connection itself: %d %s", got.status, got.body)
	}

	// Nor does a code from before let one in: what the person allowed went with the membership.
	a.join(t, ada, beta, bob, "member")
	both, one := a.allowed(t, bob, false, acme, beta), a.allowed(t, bob, false, acme)
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/members/", inAcme.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove again: %d %s", got.status, got.body)
	}
	a.join(t, ada, acme, bob, "member")
	if got, _ := a.exchange(t, a.codeForm(both, nil)); got.status != http.StatusOK {
		t.Errorf("a code for two Spaces: %d %s", got.status, got.body)
	}
	if n := reached(bob); n != 1 || a.count(t, "select count(*) from app_connection_spaces where account_id = $1 and space_id = $2", bob.id, beta.Id) != 1 {
		t.Errorf("with a code from before, %d Spaces, want beta alone", n)
	}
	got, none := a.exchange(t, a.codeForm(one, nil))
	refused(t, "a code for the Space they left", got, none, "invalid_grant")
}

// The Space may have closed between the decision and the exchange.
func TestACodeReachesOnlyWhatIsStillOpen(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, beta := a.space(t, ada, "acme"), a.space(t, ada, "beta")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	code := a.allowed(t, ada, false, acme, beta)
	a.openToApps(t, beta, false)
	if got, _ := a.exchange(t, a.codeForm(code, nil)); got.status != http.StatusOK {
		t.Fatalf("exchange: %d %s", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from app_connection_spaces where space_id = $1", beta.Id); n != 0 {
		t.Error("the connection reaches a Space that closed")
	}
	code = a.allowed(t, ada, false, acme)
	a.openToApps(t, acme, false)
	got, tokens := a.exchange(t, a.codeForm(code, nil))
	refused(t, "no Space left", got, tokens, "invalid_grant")
}

func TestARefreshTokenHoldsOnce(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	first := a.connected(t, ada, false, acme)
	if first.Scope != "spaces:read conversations:read members:read messages:read" {
		t.Errorf("scope of a connection that only reads: %q", first.Scope)
	}

	other := refreshForm(first.RefreshToken)
	other.Set("client_id", namedApplication.ClientID)
	got, tokens := a.exchange(t, other)
	refused(t, "another application", got, tokens, "invalid_grant")
	elsewhere := refreshForm(first.RefreshToken)
	elsewhere.Set("resource", "https://elsewhere.example/mcp")
	got, tokens = a.exchange(t, elsewhere)
	refused(t, "another resource", got, tokens, "invalid_target")
	got, tokens = a.exchange(t, refreshForm(first.AccessToken))
	refused(t, "the access token", got, tokens, "invalid_grant")

	got, second := a.exchange(t, refreshForm(first.RefreshToken))
	if got.status != http.StatusOK || second.RefreshToken == first.RefreshToken || second.AccessToken == first.AccessToken || second.Scope != first.Scope {
		t.Fatalf("refresh: %d %s", got.status, got.body)
	}
	if n := a.connections(t); n != 1 {
		t.Fatalf("%d connections after a refresh", n)
	}
	// In the last hour of its 90 days, a connection gives no token that would hold longer than itself.
	a.sql(t, "update app_connections set created_at = now() - interval '90 days' + interval '20 minutes'")
	got, second = a.exchange(t, refreshForm(second.RefreshToken))
	if got.status != http.StatusOK || second.ExpiresIn > 1200 || second.ExpiresIn < 1100 {
		t.Errorf("20 minutes before the end: %d, for %d seconds", got.status, second.ExpiresIn)
	}
	// Nor one that holds longer than the 30 days without use, which are over in 20 minutes.
	a.sql(t, "update app_connections set created_at = now() - interval '40 days', expires_at = now() + interval '20 minutes'")
	got, second = a.exchange(t, refreshForm(second.RefreshToken))
	if got.status != http.StatusOK || second.ExpiresIn > 1200 || second.ExpiresIn < 1100 {
		t.Errorf("20 minutes before it ends unused: %d, for %d seconds", got.status, second.ExpiresIn)
	}
	// The old one again: whoever has it is not the application, or the application is not alone.
	got, tokens = a.exchange(t, refreshForm(first.RefreshToken))
	refused(t, "the old refresh token", got, tokens, "invalid_grant")
	got, tokens = a.exchange(t, refreshForm(second.RefreshToken))
	refused(t, "the new one after that", got, tokens, "invalid_grant")
	if n := a.connections(t); n != 0 {
		t.Errorf("%d connections after the old token came again", n)
	}
	if ended := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "connection.ended"); ended.Data["reason"] != "reused" {
		t.Errorf("audit log: %+v", ended)
	}
}

// Two exchanges of one refresh token at the same moment: one pair at most, and the connection ends.
func TestARefreshTokenHoldsOnceAlsoAtTheSameMoment(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	granted := a.atOnce(t, 4, refreshForm(a.connected(t, ada, false, acme).RefreshToken))
	if granted != 1 || a.connections(t) != 0 {
		t.Errorf("%d pairs, %d connections", granted, a.connections(t))
	}
}

func TestAnApplicationGivesItsAccessBack(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	tokens := a.connected(t, ada, false, acme)
	revoke := func(token string) answer {
		return a.request(t, a.script(), http.MethodPost, "/auth/revoke", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, strings.NewReader(url.Values{"token": {token}}.Encode()))
	}
	// An access token takes back itself; nobody learns whether a value was a token.
	for _, token := range []string{tokens.AccessToken, tokens.AccessToken, "nacho_mcp_" + strings.Repeat("x", 43), "anything"} {
		if got := revoke(token); got.status != http.StatusOK || len(got.body) != 0 {
			t.Errorf("revoke: %d %q", got.status, got.body)
		}
	}
	if n := a.connections(t); n != 1 {
		t.Fatalf("%d connections after an access token was given back", n)
	}
	if got := revoke(tokens.RefreshToken); got.status != http.StatusOK || a.connections(t) != 0 {
		t.Errorf("revoke with the refresh token: %d, %d connections", got.status, a.connections(t))
	}
	if ended := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "connection.ended"); ended.Data["reason"] != "revoked" {
		t.Errorf("audit log: %+v", ended)
	}
	if got := revoke(""); got.status != http.StatusBadRequest {
		t.Errorf("without a token: %d", got.status)
	}
}

// What the settings of an account show of its applications, and that "Disconnect" ends one there and then.
func TestAPersonSeesAndDisconnectsTheirApplications(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, beta, gone := a.space(t, ada, "acme"), a.space(t, ada, "beta"), a.space(t, ada, "gone")
	for _, space := range []openapi.Space{acme, beta, gone} {
		a.openToApps(t, space, true)
	}
	const path = "/api/v1/account/connected-applications"
	list := func(who *person) openapi.ConnectedApplicationList {
		t.Helper()
		return into[openapi.ConnectedApplicationList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK)
	}
	if none := list(ada); none.Endpoint != a.origin+"/mcp" || none.Items == nil || len(none.Items) != 0 {
		t.Errorf("before the first: %+v", none)
	}

	first := a.connected(t, ada, false, acme)
	second := a.connected(t, ada, true, acme, beta, gone)
	a.openToApps(t, beta, false)
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", gone.Id)
	ask[spacesAnswer](t, a.application(t, second.AccessToken, ""), "list_spaces", nil)

	shown := list(ada).Items
	if len(shown) != 2 {
		t.Fatalf("%d applications, want 2", len(shown))
	}
	writes, reads := shown[0], shown[1]
	if writes.Name != "Assistant" || writes.Host == nil || *writes.Host != "assistant.example" || !writes.Write || reads.Write {
		t.Errorf("shown: %+v and %+v", writes, reads)
	}
	if writes.LastUsedAt == nil || !writes.LastUsedAt.Equal(writes.LastUsedAt.Truncate(time.Hour)) || reads.LastUsedAt != nil {
		t.Errorf("last used at %v and %v, want the hour and nothing", writes.LastUsedAt, reads.LastUsedAt)
	}
	if left := time.Until(reads.ExpiresAt); left < 29*24*time.Hour || left > 30*24*time.Hour || time.Since(reads.ConnectedAt) > time.Minute {
		t.Errorf("connected at %v, ends at %v", reads.ConnectedAt, reads.ExpiresAt)
	}
	access := func(application openapi.ConnectedApplication) map[string]openapi.ApplicationRequestSpaceAccess {
		spaces := map[string]openapi.ApplicationRequestSpaceAccess{}
		for _, space := range application.Spaces {
			spaces[space.Name] = space.Access
		}
		return spaces
	}
	if got, want := access(writes), (map[string]openapi.ApplicationRequestSpaceAccess{"Acme": openapi.ApplicationAccessOpen, "Beta": openapi.ApplicationAccessClosed}); !maps.Equal(got, want) {
		t.Errorf("spaces: %v, want %v", got, want)
	}
	if got := access(reads); len(got) != 1 || got["Acme"] != openapi.ApplicationAccessOpen {
		t.Errorf("spaces: %v", got)
	}

	// Somebody else sees none of it and ends none of it.
	if others := list(bob).Items; len(others) != 0 {
		t.Errorf("somebody else sees %+v", others)
	}
	one := path + "/" + writes.Id.String()
	for name, got := range map[string]answer{
		"somebody else's": a.call(t, bob, http.MethodDelete, one, nil),
		"none at all":     a.call(t, ada, http.MethodDelete, path+"/"+uuid.NewString(), nil),
	} {
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("disconnect %s: %d %s", name, got.status, got.body)
		}
	}
	if n := a.connections(t); n != 2 {
		t.Fatalf("%d connections, want both", n)
	}

	if got := a.call(t, ada, http.MethodDelete, one, nil); got.status != http.StatusNoContent {
		t.Fatalf("disconnect: %d %s", got.status, got.body)
	}
	for token, want := range map[string]int{second.AccessToken: http.StatusUnauthorized, first.AccessToken: http.StatusOK} {
		got := a.request(t, a.script(), http.MethodPost, "/mcp", map[string]string{
			"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25",
		}, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_spaces","arguments":{}}}`))
		if got.status != want {
			t.Errorf("the next request: %d %s, want %d", got.status, got.body, want)
		}
	}
	got, tokens := a.exchange(t, refreshForm(second.RefreshToken))
	refused(t, "after the end", got, tokens, "invalid_grant")
	if left := list(ada).Items; len(left) != 1 || left[0].Id != reads.Id {
		t.Errorf("left: %+v", left)
	}
	if got := a.call(t, ada, http.MethodDelete, one, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a second time: %d %s", got.status, got.body)
	}
	// Every Space it reached reads it in its log, the closed one as well.
	for _, space := range []openapi.Space{acme, beta} {
		ended := entry(t, a.allAuditEvents(t, ada, space, "", 100), "connection.ended")
		if ended.Data["reason"] != "disconnected" || ended.Actor == nil || ended.Actor.Id != space.Membership.MemberId {
			t.Errorf("audit log of %s: %+v", space.Slug, ended)
		}
	}
}

// What the profile says of a connection near its end, of one that has run out, and of one in a Space where the person
// has become a guest.
func TestTheProfileSaysHowAConnectionStands(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, gone := a.space(t, ada, "acme"), a.space(t, ada, "gone")
	bobInAcme := a.join(t, ada, acme, bob, "member")
	for _, space := range []openapi.Space{acme, gone} {
		a.openToApps(t, space, true)
	}
	const path = "/api/v1/account/connected-applications"
	only := func(who *person) openapi.ConnectedApplication {
		t.Helper()
		items := into[openapi.ConnectedApplicationList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK).Items
		if len(items) != 1 {
			t.Fatalf("%d applications, want one", len(items))
		}
		return items[0]
	}

	a.connected(t, bob, false, acme)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobInAcme.Id), object{"role": "guest"}); got.status != http.StatusOK {
		t.Fatalf("make a guest: %d %s", got.status, got.body)
	}
	if shown := only(bob); len(shown.Spaces) != 1 || shown.Spaces[0].Access != openapi.ApplicationAccessGuest {
		t.Errorf("a guest reads %+v", shown.Spaces)
	}

	a.connected(t, ada, false, acme, gone)
	// Named in the values, an application has no host.
	a.sql(t, "update app_connections set host = '' where account_id = $1", ada.id)
	if shown := only(ada); shown.Host != nil || !shown.Renews {
		t.Errorf("a new one: %+v", shown)
	}
	// Used every day, it ends 90 days after it was made all the same.
	a.sql(t, `update app_connections set created_at = now() - interval '70 days',
		expires_at = now() - interval '70 days' + interval '2160 hours' where account_id = $1`, ada.id)
	if shown := only(ada); shown.Renews {
		t.Errorf("at its last end: %+v", shown)
	}

	// The access request names a Space that is deleted and can still be restored.
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", gone.Id)
	export := exported[openapi.AccountExport](t, a, ada, "/api/v1/account/export", "nacho-account")
	if apps := export.ConnectedApplications; apps == nil || len(*apps) != 1 || len((*apps)[0].Spaces) != 2 {
		t.Errorf("the access request says %+v", apps)
	}
	if shown := only(ada); len(shown.Spaces) != 1 {
		t.Errorf("the profile shows %+v", shown.Spaces)
	}

	// Run out, it has ended, although its row waits for the job that removes it.
	one := path + "/" + only(ada).Id.String()
	a.sql(t, "update app_connections set expires_at = now() where account_id = $1", ada.id)
	if left := into[openapi.ConnectedApplicationList](t, a.call(t, ada, http.MethodGet, path, nil), http.StatusOK).Items; len(left) != 0 {
		t.Errorf("one that ran out is shown: %+v", left)
	}
	if got := a.call(t, ada, http.MethodDelete, one, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("disconnect one that ran out: %d %s", got.status, got.body)
	}
	if n := a.connections(t); n != 2 {
		t.Errorf("%d connections are left, want both rows", n)
	}
}

// A Space is closed to applications until an owner opens it: an admin changes every other setting, not this one.
func TestOnlyAnOwnerOpensASpaceToApplications(t *testing.T) {
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, eve, "member")
	member := a.join(t, ada, acme, bob, "member")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member.Id), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("role: %d %s", got.status, got.body)
	}
	change := func(who *person, settings object) answer {
		t.Helper()
		current := into[openapi.Space](t, a.call(t, who, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		return a.call(t, who, http.MethodPatch, spacePath(acme), object{"settings": settings}, ifMatch(current.Etag))
	}
	setting := func() bool {
		t.Helper()
		return into[openapi.Space](t, a.call(t, eve, http.MethodGet, spacePath(acme), nil), http.StatusOK).Settings.MembersMayConnectApps
	}
	if setting() {
		t.Fatal("a new Space is open to applications")
	}
	for name, settings := range map[string]object{
		"alone": {"membersMayConnectApps": true}, "among others": {"membersMayConnectApps": true, "membersMayInvite": true},
	} {
		if got := change(bob, settings); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("an admin opens it, %s: %d %s", name, got.status, got.body)
		}
	}
	if setting() || into[openapi.Space](t, a.call(t, eve, http.MethodGet, spacePath(acme), nil), http.StatusOK).Settings.MembersMayInvite {
		t.Error("a refused change left something behind")
	}
	if got := change(ada, object{"membersMayConnectApps": true}); got.status != http.StatusOK || !setting() {
		t.Fatalf("an owner opens it: %d %s", got.status, got.body)
	}
	changed := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "space.updated")
	if fields, ok := changed.Data["changed"].([]any); !ok || len(fields) != 1 || fields[0] != "settings.membersMayConnectApps" {
		t.Errorf("audit log: %+v", changed)
	}
	// Named with the value it has, it is no change: an admin's client may send all it knows.
	if got := change(bob, object{"membersMayConnectApps": true, "membersMayInvite": true}); got.status != http.StatusOK {
		t.Errorf("an admin changes another setting: %d %s", got.status, got.body)
	}
	if got := change(bob, object{"membersMayConnectApps": false}); !got.failed(t, http.StatusForbidden, "forbidden") || !setting() {
		t.Errorf("an admin closes it: %d %s", got.status, got.body)
	}
	if got := change(ada, object{"membersMayConnectApps": false}); got.status != http.StatusOK || setting() {
		t.Errorf("an owner closes it: %d %s", got.status, got.body)
	}
}

// The token of a connected application opens the MCP endpoint alone: not the API, not the events, also not next to the
// cookie of the person.
func TestTheTokenOfAnApplicationOpensNothingElse(t *testing.T) {
	a := newApp(t)
	l := a.startRealtime(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	tokens := a.connected(t, ada, true, acme)
	for _, path := range []string{"/api/v1/account", "/api/v1/spaces", spacePath(acme), spacePath(acme, "/conversations")} {
		for _, token := range []string{tokens.AccessToken, tokens.RefreshToken} {
			got := a.asBot(t, token, http.MethodGet, path, nil)
			if !got.failed(t, http.StatusUnauthorized, "unauthenticated") || got.header.Get("WWW-Authenticate") != `Bearer error="invalid_token"` {
				t.Errorf("GET %s: %d %s", path, got.status, got.body)
			}
		}
		both := a.do(t, ada.client, http.MethodGet, path, map[string]string{"Authorization": "Bearer " + tokens.AccessToken})
		if !both.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("GET %s with the cookie as well: %d %s", path, both.status, both.body)
		}
	}
	for want, header := range map[int]http.Header{
		http.StatusUnauthorized: {},
		http.StatusBadRequest:   {"Cookie": {auth.SessionCookie + "=anything"}},
	} {
		header.Set("Authorization", "Bearer "+tokens.AccessToken)
		conn, got, err := websocket.Dial(context.Background(), l.url, &websocket.DialOptions{HTTPHeader: header})
		if err == nil {
			_ = conn.CloseNow()
		}
		if err == nil || got == nil || got.StatusCode != want {
			t.Errorf("handshake of /ws: %v, %v; want %d", got, err, want)
		}
	}
}

// What makes a stolen browser harmless makes a connection from it harmless as well.
func TestConnectionsEndWithThePassword(t *testing.T) {
	a := newBuiltInApp(t, everybody)
	a.startWorker(t)
	const password = "correct horse battery"
	grace := &person{name: "grace", email: "grace@example.com", client: a.registered(t, "grace@example.com", password, 0)}
	account := into[openapi.Account](t, a.call(t, grace, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	grace.id = account.Id
	into[openapi.Account](t, a.call(t, grace, http.MethodPatch, "/api/v1/account", object{"name": "Grace"}, ifMatch(account.Etag)), http.StatusOK)
	acme := a.space(t, grace, "acme")
	a.openToApps(t, acme, true)
	a.publishAssistant()

	// More than ten minutes after the sign-in, the password confirms the decision.
	a.sql(t, "update sessions set created_at = now() - interval '11 minutes'")
	form := allowing(grace, a.requested(t, grace, nil), true, acme)
	page := into[openapi.ApplicationRequest](t, a.call(t, grace, http.MethodGet, "/api/v1/account/application-request?request="+url.QueryEscape(form.Get("request")), nil), http.StatusOK)
	if page.Confirmation != openapi.ApplicationRequestConfirmation("password") {
		t.Errorf("the page asks for %q", page.Confirmation)
	}
	// None at all is no attempt: the page may have loaded while the sign-in was recent enough.
	for _, tc := range []struct {
		wrong, problem string
		attempts       int
	}{{"", "password_required", 0}, {"wrong horse battery", "password", 1}} {
		form.Set("password", tc.wrong)
		query := leadsTo(t, a.decide(t, grace, form), askingPage)
		if query.Get("problem") != tc.problem || query.Has("write") || strings.Contains(query.Encode(), "horse") {
			t.Errorf("with the password %q: %v", tc.wrong, query)
		}
		// The account is known in the browser it registered in: the attempt counts there, not on the account's counter.
		if n := a.count(t, "select failed_attempts from account_browsers where account_id = $1", grace.id); n != tc.attempts {
			t.Errorf("with the password %q: %d attempts, want %d", tc.wrong, n, tc.attempts)
		}
		if n := a.count(t, "select failed_attempts from account_credentials where account_id = $1", grace.id); n != 0 {
			t.Errorf("with the password %q: %d attempts on the account's counter", tc.wrong, n)
		}
	}
	form.Set("password", password)
	// A new password set in this very session while the old one confirms: the session stays, the confirmation does not.
	raced := a.whileHeld(t, grace.id, "update account_credentials set password_hash = password_hash || 'x' where account_id = $1",
		func() answer { return a.decide(t, grace, form) })
	if query := leadsTo(t, raced, askingPage); query.Get("problem") != "password" || a.count(t, "select count(*) from app_connection_codes") != 0 {
		t.Errorf("with a password changed meanwhile: %v", query)
	}
	a.sql(t, "update account_credentials set password_hash = left(password_hash, -1)")
	code := back(t, a.decide(t, grace, form), assistantBack).Get("code")
	got, tokens := a.exchange(t, a.codeForm(code, nil))
	if got.status != http.StatusOK {
		t.Fatalf("exchange: %d %s", got.status, got.body)
	}

	// Signing out in the browser ends nothing; a new password ends the connection and the code not exchanged yet.
	other := &person{id: grace.id, client: a.browser(t)}
	signIn := func(client *http.Client, password string) {
		t.Helper()
		if answer := a.postBefore(t, client, "/auth/sign-ins", map[string]string{"email": "grace@example.com", "password": password}); answer.status != http.StatusOK {
			t.Fatalf("sign-in: %d %s", answer.status, answer.body)
		}
	}
	signIn(other.client, password)
	waiting := a.allowed(t, other, false, acme)
	if answer := a.call(t, other, http.MethodDelete, "/api/v1/session", nil); answer.status != http.StatusNoContent {
		t.Fatalf("sign-out: %d %s", answer.status, answer.body)
	}
	got, tokens = a.exchange(t, refreshForm(tokens.RefreshToken))
	if got.status != http.StatusOK {
		t.Fatalf("after the sign-out: %d %s", got.status, got.body)
	}
	const next = "a new horse battery"
	if answer := a.sendJSON(t, grace.client, http.MethodPut, "/api/v1/account/password", map[string]string{"currentPassword": password, "newPassword": next}); answer.status != http.StatusNoContent {
		t.Fatalf("password change: %d %s", answer.status, answer.body)
	}
	got, refusedTokens := a.exchange(t, refreshForm(tokens.RefreshToken))
	refused(t, "after a new password", got, refusedTokens, "invalid_grant")
	got, refusedTokens = a.exchange(t, a.codeForm(waiting, nil))
	refused(t, "a code from before", got, refusedTokens, "invalid_grant")
	if n := a.connections(t); n != 0 {
		t.Errorf("%d connections after a new password", n)
	}
	ended := entry(t, a.allAuditEvents(t, grace, acme, "", 100), "connection.ended")
	if ended.Data["reason"] != "security" || ended.Actor == nil {
		t.Errorf("audit log: %+v", ended)
	}

	// The same through "Forgot password".
	signIn(grace.client, next)
	a.connected(t, grace, false, acme)
	eventually(t, "the notice about the new password", func() bool { return len(a.outbox.To("grace@example.com")) == 2 })
	before := len(a.outbox.To("grace@example.com"))
	if answer := a.postBefore(t, a.browser(t), "/auth/password-resets", map[string]string{"email": "grace@example.com", "captcha": ""}); answer.status != http.StatusAccepted {
		t.Fatalf("reset: %d %s", answer.status, answer.body)
	}
	set := a.postBefore(t, a.browser(t), "/auth/passwords", map[string]string{"token": a.secretIn(t, "grace@example.com", before+1), "password": "one more horse battery"})
	if set.status != http.StatusOK {
		t.Fatalf("password: %d %s", set.status, set.body)
	}
	if n := a.connections(t); n != 0 {
		t.Errorf("%d connections after a reset", n)
	}

	// And through the link for a first password, which an account made by whoever runs the installation gets: until it is
	// used, its person may have signed in through a provider and connected something.
	signIn(grace.client, "one more horse battery")
	a.connected(t, grace, false, acme)
	eventually(t, "the notice about the reset", func() bool { return len(a.outbox.To("grace@example.com")) == before+2 })
	before = len(a.outbox.To("grace@example.com"))
	if answer := a.postBefore(t, a.browser(t), "/auth/password-resets", map[string]string{"email": "grace@example.com", "captcha": ""}); answer.status != http.StatusAccepted {
		t.Fatalf("link: %d %s", answer.status, answer.body)
	}
	token := a.secretIn(t, "grace@example.com", before+1)
	a.sql(t, "update email_links set purpose = 'set_password' where account_id = $1", grace.id)
	if set := a.postBefore(t, a.browser(t), "/auth/passwords", map[string]string{"token": token, "password": "the first horse battery"}); set.status != http.StatusOK {
		t.Fatalf("first password: %d %s", set.status, set.body)
	}
	if n := a.connections(t); n != 0 {
		t.Errorf("%d connections after a first password", n)
	}
}

func TestConnectionsEndWithTheAccount(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.openToApps(t, acme, true)
	a.join(t, ada, acme, bob, "member")
	tokens := a.connected(t, bob, false, acme)
	kept := a.connected(t, ada, false, acme)
	code := a.allowed(t, bob, false, acme)

	if got := a.deleteAccount(t, bob, bob.email); got.status != http.StatusNoContent {
		t.Fatalf("delete account: %d %s", got.status, got.body)
	}
	got, answered := a.exchange(t, refreshForm(tokens.RefreshToken))
	refused(t, "after the deletion", got, answered, "invalid_grant")
	got, answered = a.exchange(t, a.codeForm(code, nil))
	refused(t, "a code from before", got, answered, "invalid_grant")
	if ended := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "connection.ended"); ended.Data["reason"] != "account_deleted" {
		t.Errorf("audit log: %+v", ended)
	}
	if got, _ := a.exchange(t, refreshForm(kept.RefreshToken)); got.status != http.StatusOK {
		t.Errorf("the connection of somebody else: %d %s", got.status, got.body)
	}
}

// A connection belongs to one account: nobody else sees it in the database either, and a Space sees only that one
// reaches it.
func TestAnAccountSeesOnlyItsOwnConnections(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, beta := a.space(t, ada, "acme"), a.space(t, bob, "beta")
	a.openToApps(t, acme, true)
	a.openToApps(t, beta, true)
	a.connected(t, ada, false, acme)
	a.allowed(t, ada, false, acme)

	seen := func(account, space uuid.UUID, table string) (n int) {
		t.Helper()
		tx, err := a.database.Pool.Begin(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		if _, err := tx.Exec(context.Background(), "select set_config('nacho.account_id', $1, true), set_config('nacho.space_id', $2, true)", account.String(), space.String()); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRow(context.Background(), "select count(*) from "+table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	for table, own := range map[string]int{"app_connections": 1, "app_connection_codes": 1, "app_connection_tokens": 2, "app_connection_spaces": 1} {
		if n := seen(ada.id, beta.Id, table); n != own {
			t.Errorf("%s: %d rows of one's own, want %d", table, n, own)
		}
		if n := seen(bob.id, beta.Id, table); n != 0 {
			t.Errorf("%s: %d rows of somebody else", table, n)
		}
		want := 0
		if table == "app_connection_spaces" {
			want = 1
		}
		if n := seen(bob.id, acme.Id, table); n != want {
			t.Errorf("%s: %d rows for the Space, want %d", table, n, want)
		}
	}
}

// How often somebody has addresses called or a password checked is bounded, and a call nobody answers is not one the
// person sees through.
func TestLookingUpApplicationsIsBraked(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	a.limits.set.Store(ratelimit.NewSet(ratelimit.Defaults(), nil))
	braked := false
	for i := range 40 {
		query := leadsTo(t, a.do(t, ada.client, http.MethodGet, a.asking(map[string]any{"client_id": "https://nowhere.example/" + strings.Repeat("a", i+1)}), nil), askingPage)
		if query.Get("problem") == "wait" {
			braked = true
			break
		}
	}
	if !braked {
		t.Error("an account has any number of addresses called")
	}
}
