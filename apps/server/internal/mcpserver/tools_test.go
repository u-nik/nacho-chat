package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const (
	origin = "https://nacho.example"
	good   = "a-token-that-holds"
)

// knownConnections holds one connection, behind the token good.
type knownConnections struct {
	scopes  []string
	broken  error
	note    error
	touched int
}

func (k *knownConnections) Lookup(_ context.Context, value string) (auth.Connection, error) {
	if k.broken != nil {
		return auth.Connection{}, k.broken
	}
	if value != good {
		return auth.Connection{}, auth.ErrNoToken
	}
	return auth.Connection{ID: uuid.New(), AccountID: uuid.New(), Scopes: k.scopes}, nil
}

func (k *knownConnections) Touch(context.Context, auth.Connection) error {
	k.touched++
	return k.note
}

// oneSpace answers the operations of a person in one Space; every other operation panics, as a nil interface does.
type oneSpace struct {
	Operations
	refuse error
}

func (o oneSpace) ListSpaces(ctx context.Context, _ openapi.ListSpacesRequestObject) (openapi.SpaceList, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Connection == nil || identity.AccountID != identity.Connection.AccountID {
		return openapi.SpaceList{}, apierror.Unauthenticated()
	}
	return openapi.SpaceList{Items: []openapi.Space{{Id: uuid.New(), Slug: "acme", Name: "Acme"}}}, o.refuse
}

func endpoint(t *testing.T, connections *knownConnections, operations Operations) (*Handler, *httptest.Server) {
	t.Helper()
	base, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	if connections.scopes == nil {
		connections.scopes = auth.ConnectionReadScopes()
	}
	handler := New(connections, operations, urls.New(base), "Nacho of Acme", prometheus.NewRegistry())
	mux := http.NewServeMux()
	mux.Handle(urls.MCPPath, handler)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return handler, server
}

const listing = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_spaces","arguments":{}}}`

func send(t *testing.T, server *httptest.Server, method, body string, header map[string]string) (*http.Response, string) {
	t.Helper()
	request, err := http.NewRequest(method, server.URL+urls.MCPPath, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]string{
		"Authorization": "Bearer " + good, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
		"MCP-Protocol-Version": "2025-11-25",
	} {
		request.Header.Set(name, value)
	}
	for name, value := range header {
		request.Header.Set(name, value)
		if value == "" {
			request.Header.Del(name)
		}
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = response.Body.Close() }()
	read, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, string(read)
}

// Before anything is read, the endpoint decides who asks (docs/specification.md 5.3).
func TestWhoMayAsk(t *testing.T) {
	const metadata = `resource_metadata="` + origin + `/.well-known/oauth-protected-resource/mcp"`
	reading := `scope="spaces:read conversations:read members:read messages:read"`
	for name, test := range map[string]struct {
		method, body string
		header       map[string]string
		scopes       []string
		broken, note error
		status       int
		code         string
		challenge    string
	}{
		"with a token":              {status: http.StatusOK},
		"from the own origin":       {header: map[string]string{"Origin": origin}, status: http.StatusOK},
		"from another origin":       {header: map[string]string{"Origin": "https://evil.example"}, status: http.StatusForbidden, code: "origin_rejected"},
		"from no origin of a page":  {header: map[string]string{"Origin": "null"}, status: http.StatusForbidden, code: "origin_rejected"},
		"without a token":           {header: map[string]string{"Authorization": ""}, status: http.StatusUnauthorized, code: "unauthenticated", challenge: "Bearer " + metadata + ", " + reading},
		"with the token of a proxy": {header: map[string]string{"Authorization": "Basic YTpi"}, status: http.StatusUnauthorized, code: "unauthenticated", challenge: "Bearer " + metadata + ", " + reading},
		"with a token that is none": {header: map[string]string{"Authorization": "Bearer nacho_bot_x"}, status: http.StatusUnauthorized, code: "unauthenticated", challenge: `Bearer error="invalid_token", ` + metadata + ", " + reading},
		"with a session as well":    {header: map[string]string{"Cookie": auth.SessionCookie + "=x"}, status: http.StatusBadRequest, code: "invalid_request"},
		"with a session alone":      {header: map[string]string{"Authorization": "", "Cookie": auth.SessionCookie + "=x"}, status: http.StatusUnauthorized, code: "unauthenticated", challenge: "Bearer " + metadata + ", " + reading},
		"while no use can be noted": {note: errors.New("no note"), status: http.StatusOK},
		"while the database is out": {broken: errors.New("no database"), status: http.StatusInternalServerError, code: "internal"},
		"to listen":                 {method: http.MethodGet, status: http.StatusMethodNotAllowed},
		"to end a session":          {method: http.MethodDelete, status: http.StatusMethodNotAllowed},
		"several at once":           {body: " [" + listing + "," + listing + "]", status: http.StatusBadRequest, code: "invalid_request"},
		"with too much":             {body: strings.Repeat(" ", maxBodyBytes) + listing, status: http.StatusRequestEntityTooLarge},
		"without the scope":         {scopes: []string{"messages:read"}, status: http.StatusForbidden, code: "insufficient_scope", challenge: `Bearer error="insufficient_scope", scope="spaces:read", ` + metadata},
	} {
		t.Run(name, func(t *testing.T) {
			handler, server := endpoint(t, &knownConnections{scopes: test.scopes, broken: test.broken, note: test.note}, oneSpace{})
			body, method := test.body, test.method
			if body == "" {
				body = listing
			}
			if method == "" {
				method = http.MethodPost
			}
			response, answer := send(t, server, method, body, test.header)
			if response.StatusCode != test.status || (test.code != "" && !strings.Contains(answer, `"code":"`+test.code+`"`)) {
				t.Errorf("status %d, %s", response.StatusCode, answer)
			}
			if got := response.Header.Get("WWW-Authenticate"); got != test.challenge {
				t.Errorf("WWW-Authenticate %q, want %q", got, test.challenge)
			}
			if response.StatusCode == http.StatusMethodNotAllowed && response.Header.Get("Allow") != http.MethodPost {
				t.Errorf("Allow %q", response.Header.Get("Allow"))
			}
			if response.Header.Get("Cache-Control") != "no-store" || response.Header.Get("X-Content-Type-Options") != "nosniff" {
				t.Errorf("headers %v", response.Header)
			}
			answered := testutil.ToFloat64(handler.calls.WithLabelValues("list_spaces", resultOK))
			if (answered == 1) != (test.status == http.StatusOK) {
				t.Errorf("%v calls answered", answered)
			}
		})
	}
}

// The library knows more requests than this server has something for; one of them would hold a connection open.
func TestOtherRequestsAreRefused(t *testing.T) {
	_, server := endpoint(t, &knownConnections{}, oneSpace{})
	for _, method := range []string{"subscriptions/listen", "resources/list", "prompts/list", "logging/setLevel", "completion/complete"} {
		response, answer := send(t, server, http.MethodPost, `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":{"_meta":{}}}`, nil)
		if !strings.Contains(answer, `"error"`) || strings.Contains(answer, `"result"`) {
			t.Errorf("%s: %d %s", method, response.StatusCode, answer)
		}
	}
}

func connect(t *testing.T, server *httptest.Server, version string) *mcp.ClientSession {
	t.Helper()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: server.URL + urls.MCPPath, HTTPClient: &http.Client{Transport: withToken{}}, DisableStandaloneSSE: true,
	}, &mcp.ClientSessionOptions{ProtocolVersion: version})
	if err != nil {
		t.Fatalf("connect with %s: %v", version, err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

type withToken struct{}

func (withToken) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	request.Header.Set("Authorization", "Bearer "+good)
	return http.DefaultTransport.RoundTrip(request)
}

// The tools are a list on purpose (docs/specification.md 3.30): what each may call and needs, whether it changes
// something and whether it reaches others.
func TestToolsArePinned(t *testing.T) {
	_, server := endpoint(t, &knownConnections{}, oneSpace{})
	want := map[string]Needs{
		"list_spaces":        {[]string{"ListSpaces"}, []openapi.Scope{"spaces:read"}},
		"list_conversations": {[]string{"ListSpaces", "ListConversations", "ListChannels"}, []openapi.Scope{"spaces:read", "conversations:read"}},
		"list_unread":        {[]string{"ListSpaces", "GetUnread", "ListConversations", "ListThreads", "ListChannels"}, []openapi.Scope{"spaces:read", "conversations:read", "messages:read"}},
		"find_members":       {[]string{"ListSpaces", "ListMembers"}, []openapi.Scope{"spaces:read", "members:read"}},
		"read_messages":      {[]string{"ListSpaces", "GetConversation", "ListMessages", "GetThread", "GetMessage", "ListChannels"}, []openapi.Scope{"spaces:read", "conversations:read", "messages:read"}},
		"read_thread":        {[]string{"ListSpaces", "GetConversation", "GetThread", "GetMessage", "ListReplies", "ListChannels"}, []openapi.Scope{"spaces:read", "conversations:read", "messages:read"}},
		"search_messages":    {[]string{"ListSpaces", "SearchMessages", "ListChannels", "GetConversation"}, []openapi.Scope{"spaces:read", "conversations:read", "messages:read"}},

		"send_message":        {[]string{"ListSpaces", "GetThread", "GetMessage", "CreateMessage", "CreateReply"}, []openapi.Scope{"spaces:read", "messages:read", "messages:write"}},
		"edit_message":        {[]string{"ListSpaces", "UpdateMessage"}, []openapi.Scope{"spaces:read", "messages:write"}},
		"schedule_message":    {[]string{"ListSpaces", "GetThread", "GetMessage", "CreateScheduledMessage"}, []openapi.Scope{"spaces:read", "messages:read", "messages:write"}},
		"add_reaction":        {[]string{"ListSpaces", "PutReaction"}, []openapi.Scope{"spaces:read", "reactions:write"}},
		"remove_reaction":     {[]string{"ListSpaces", "DeleteReaction"}, []openapi.Scope{"spaces:read", "reactions:write"}},
		"open_direct_message": {[]string{"ListSpaces", "OpenDirectConversation"}, []openapi.Scope{"spaces:read", "conversations:write"}},
	}
	// Whether a tool writes, and so reaches others, and whether it takes away what was there: an application asks the
	// person by it.
	writes := map[string]bool{
		"send_message": false, "edit_message": true, "schedule_message": false, "add_reaction": false, "remove_reaction": true,
		"open_direct_message": false,
	}
	got := Tools()
	if !slices.Equal(slices.Sorted(maps.Keys(got)), slices.Sorted(maps.Keys(want))) {
		t.Fatalf("tools %v", slices.Sorted(maps.Keys(got)))
	}
	for name, needs := range want {
		if !slices.Equal(got[name].Operations, needs.Operations) || !slices.Equal(got[name].Scopes, needs.Scopes) {
			t.Errorf("%s needs %v, want %v", name, got[name], needs)
		}
	}
	for _, version := range []string{"2026-07-28", "2025-11-25", "2025-06-18"} {
		session := connect(t, server, version)
		list, err := session.ListTools(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(list.Tools) != len(want) {
			t.Errorf("%s: %d tools", version, len(list.Tools))
		}
		for _, tool := range list.Tools {
			replaces, writing := writes[tool.Name]
			if hints := tool.Annotations; tool.Title == "" || tool.Description == "" || hints == nil || hints.ReadOnlyHint == writing ||
				hints.OpenWorldHint == nil || *hints.OpenWorldHint != writing || hints.DestructiveHint == nil || *hints.DestructiveHint != replaces {
				t.Errorf("%s: %+v, annotations %+v", tool.Name, tool, tool.Annotations)
			}
			for what, raw := range map[string]any{"input": tool.InputSchema, "output": tool.OutputSchema} {
				text, err := json.Marshal(raw)
				if err != nil {
					t.Fatal(err)
				}
				var schema jsonschema.Schema
				if err := json.Unmarshal(text, &schema); err != nil {
					t.Fatal(err)
				}
				if schema.Type != "object" || strings.Contains(string(text), `"null"`) || strings.Contains(string(text), "additionalProperties") == (what == "output") {
					t.Errorf("%s of %s: %s", what, tool.Name, text)
				}
			}
		}
	}
}

// What a tool answers comes structured, and as text for an application that knows only that.
func TestAToolAnswers(t *testing.T) {
	connections := &knownConnections{}
	handler, server := endpoint(t, connections, oneSpace{})
	for i, version := range []string{"2026-07-28", "2025-11-25"} {
		result, err := connect(t, server, version).CallTool(t.Context(), &mcp.CallToolParams{Name: "list_spaces"})
		if err != nil || result.IsError {
			t.Fatalf("%s: %v, %+v", version, err, result)
		}
		structured, err := json.Marshal(result.StructuredContent)
		if err != nil || !strings.Contains(string(structured), `"name":"Acme"`) || !strings.Contains(string(structured), `"url":"`+origin+`/s/acme"`) {
			t.Errorf("%s: %s, %v", version, structured, err)
		}
		if text, ok := result.Content[0].(*mcp.TextContent); !ok || !strings.Contains(text.Text, `"name":"Acme"`) {
			t.Errorf("%s: content %+v", version, result.Content)
		}
		if got := testutil.ToFloat64(handler.calls.WithLabelValues("list_spaces", resultOK)); got != float64(i+1) {
			t.Errorf("%v calls counted, want %d", got, i+1)
		}
	}
	if connections.touched == 0 {
		t.Error("the use of the connection was not noted")
	}
}

// A call that fails is a result the model reads, with the code of the API; what broke inside stays in the log.
func TestACallThatFails(t *testing.T) {
	waiting := apierror.RateLimited(1500e6)
	for name, test := range map[string]struct {
		tool      string
		arguments map[string]any
		refuse    error
		want      failure
	}{
		"refused by the API":        {refuse: waiting, want: failure{Code: "rate_limited", Message: waiting.Message, RetryAfterSeconds: 2}},
		"a field of the API":        {refuse: apierror.InvalidFields([]apierror.FieldError{{Field: "body", Code: "too_long"}}), want: failure{Code: "invalid_request", Fields: []apierror.FieldError{{Field: "text", Code: "too_long"}}}},
		"broken inside":             {refuse: errors.New("secret detail"), want: failure{Code: "internal", Message: "internal error"}},
		"a Space it cannot reach":   {tool: "list_conversations", arguments: map[string]any{"space": "other"}, want: failure{Code: "not_found", Message: "there is no such Space, or this application does not reach it"}},
		"arguments that do not fit": {tool: "list_conversations", arguments: map[string]any{"space": 7}, want: failure{Code: "invalid_request"}},
	} {
		t.Run(name, func(t *testing.T) {
			handler, server := endpoint(t, &knownConnections{}, oneSpace{refuse: test.refuse})
			if test.tool == "" {
				test.tool = "list_spaces"
			}
			result, err := connect(t, server, "").CallTool(t.Context(), &mcp.CallToolParams{Name: test.tool, Arguments: test.arguments})
			if err != nil || !result.IsError || result.StructuredContent != nil {
				t.Fatalf("%v, %+v", err, result)
			}
			var got failure
			text := result.Content[0].(*mcp.TextContent).Text
			if err := json.Unmarshal([]byte(text), &got); err != nil {
				t.Fatalf("%s: %v", text, err)
			}
			if test.want.Message == "" {
				test.want.Message = got.Message
			}
			if test.want.Fields != nil && !slices.Equal(got.Fields, test.want.Fields) {
				t.Errorf("fields %+v, want %+v", got.Fields, test.want.Fields)
			}
			if got.Code != test.want.Code || got.Message != test.want.Message || got.RetryAfterSeconds != test.want.RetryAfterSeconds {
				t.Errorf("got %s, want %+v", text, test.want)
			}
			if got := testutil.ToFloat64(handler.calls.WithLabelValues(test.tool, string(test.want.Code))); got != 1 {
				t.Errorf("counted %v", got)
			}
		})
	}
}

// The library runs a call in a goroutine of its own, where nothing else catches what breaks.
func TestAPanicInAToolEndsTheCallAlone(t *testing.T) {
	handler, server := endpoint(t, &knownConnections{}, oneSpace{})
	session := connect(t, server, "")
	if _, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "find_members"}); err == nil || !strings.Contains(err.Error(), "internal error") {
		t.Errorf("a tool that breaks: %v", err)
	}
	if got := testutil.ToFloat64(handler.calls.WithLabelValues("find_members", "internal")); got != 1 {
		t.Errorf("counted %v", got)
	}
	if result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_spaces"}); err != nil || result.IsError {
		t.Errorf("the next call: %v, %+v", err, result)
	}
}

// A tool somebody makes up is no label of the metric.
func TestAnUnknownToolIsNotCounted(t *testing.T) {
	handler, server := endpoint(t, &knownConnections{}, oneSpace{})
	before := testutil.CollectAndCount(handler.calls)
	if _, err := connect(t, server, "").CallTool(t.Context(), &mcp.CallToolParams{Name: "made_up"}); err == nil {
		t.Error("an unknown tool answers")
	}
	if after := testutil.CollectAndCount(handler.calls); after != before {
		t.Errorf("%d series, before %d", after, before)
	}
}
