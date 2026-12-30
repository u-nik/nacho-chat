package events

import (
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"go.yaml.in/yaml/v3"
)

// chartPermissions reads what the chart allows the user of the roles in the bundled NATS.
func chartPermissions(t *testing.T) (publish, subscribe []string) {
	t.Helper()
	content, err := os.ReadFile(filepath.Join("..", "..", "..", "..", ".infra", "templates", "_nats.tpl"))
	if err != nil {
		t.Fatal(err)
	}
	_, rest, found := strings.Cut(string(content), "{{- define \"nacho.natsPermissions\" -}}\n")
	block, _, ended := strings.Cut(rest, "{{- end }}")
	if !found || !ended {
		t.Fatal("_nats.tpl does not define nacho.natsPermissions")
	}
	type list struct {
		Allow []string `yaml:"allow"`
	}
	var permissions struct {
		Publish   list `yaml:"publish"`
		Subscribe list `yaml:"subscribe"`
	}
	if err := yaml.Unmarshal([]byte(block), &permissions); err != nil {
		t.Fatalf("nacho.natsPermissions: %v", err)
	}
	return permissions.Publish.Allow, permissions.Subscribe.Allow
}

// Whoever runs a NATS of their own sets up its user by the documentation.
func TestTheDocumentationNamesWhatTheUserOfAnExternalNATSNeeds(t *testing.T) {
	publish, subscribe := chartPermissions(t)
	for _, language := range []string{"en", "de"} {
		page := filepath.Join("apps", "docs", "src", "content", "docs", language, "installation", "production.md")
		content, err := os.ReadFile(filepath.Join("..", "..", "..", "..", page))
		if err != nil {
			t.Fatal(err)
		}
		for _, pattern := range append(publish, subscribe...) {
			if !strings.Contains(string(content), "`"+pattern+"`") {
				t.Errorf("%s does not name %s, which the chart allows the roles", page, pattern)
			}
		}
	}
}

// covers reports whether subject, which may hold wildcards itself, lies within pattern, as NATS compares the two.
func covers(pattern, subject string) bool {
	want, got := strings.Split(pattern, "."), strings.Split(subject, ".")
	for i, token := range want {
		if token == ">" {
			return len(got) > i
		}
		if i >= len(got) || got[i] == ">" || (token != "*" && token != got[i]) {
			return false
		}
	}
	return len(want) == len(got)
}

// allowedAhead holds what the chart allows although no role uses it yet: a new subject gets its permission one release
// before the first pod uses it (docs/specification.md 5.8). The change that uses it takes it out of here.
var allowedAhead []string

// subjectBuilders names the functions of this package that build a subject: the exported ones that return a string.
func subjectBuilders(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		for _, declaration := range parsed.Decls {
			f, ok := declaration.(*ast.FuncDecl)
			if !ok || f.Recv != nil || !f.Name.IsExported() || f.Type.Results == nil || len(f.Type.Results.List) != 1 {
				continue
			}
			if result, ok := f.Type.Results.List[0].Type.(*ast.Ident); ok && result.Name == "string" {
				names = append(names, f.Name.Name)
			}
		}
	}
	return names
}

// A subject the chart does not allow is one nobody hears: NATS drops what is published on it, and the pod only logs it.
// The other way round, the user may do nothing the roles have no use for.
func TestTheChartAllowsTheSubjectsOfTheEventsAndNoOthers(t *testing.T) {
	id := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")
	built := map[string]string{
		"ToConversation": ToConversation(id, id), "ToMember": ToMember(id, id), "ToSpace": ToSpace(id),
		"ToGuests": ToGuests(id), "ToAccount": ToAccount(id), "ToTyping": ToTyping(id, id), "ToPresence": ToPresence(id),
		"SessionEnded": SessionEnded(id), "TokenEnded": TokenEnded(id),
	}
	for _, name := range subjectBuilders(t) {
		if _, ok := built[name]; !ok {
			t.Errorf("%s builds a subject that this test does not compare with the chart", name)
		}
	}
	events := slices.Collect(maps.Values(built))
	stream := "KV_" + presenceBucket
	publish, subscribe := chartPermissions(t)
	for _, pattern := range allowedAhead {
		if !slices.Contains(publish, pattern) && !slices.Contains(subscribe, pattern) {
			t.Errorf("allowedAhead names %s, which the chart does not allow", pattern)
		}
	}
	for _, c := range []struct {
		what     string
		allowed  []string
		subjects []string
	}{
		{"publish", publish, append(slices.Clone(events),
			"$JS.API.INFO", "$JS.API.STREAM.INFO."+stream, "$JS.API.STREAM.CREATE."+stream, "$JS.API.STREAM.UPDATE."+stream,
			"$JS.API.DIRECT.GET."+stream+".$KV."+presenceBucket+".key", "$KV."+presenceBucket+".key")},
		{"subscribe", subscribe, append(slices.Clone(events), SessionEndedAll, TokenEndedAll, "_INBOX.inbox.reply")},
	} {
		for _, subject := range c.subjects {
			if !slices.ContainsFunc(c.allowed, func(pattern string) bool { return covers(pattern, subject) }) {
				t.Errorf("the chart does not let the roles %s to %s", c.what, subject)
			}
		}
		for _, pattern := range c.allowed {
			used := slices.ContainsFunc(c.subjects, func(subject string) bool { return covers(pattern, subject) })
			switch ahead := slices.Contains(allowedAhead, pattern); {
			case !used && !ahead:
				t.Errorf("the chart lets the roles %s to %s, which none of them uses (one release ahead: allowedAhead)", c.what, pattern)
			case used && ahead:
				t.Errorf("the roles use %s: take it out of allowedAhead", pattern)
			}
		}
	}
}
