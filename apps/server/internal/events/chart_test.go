package events

import (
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

// Whoever runs a NATS of their own sets up its user by the operations guide.
func TestTheOperationsGuideNamesWhatTheUserOfAnExternalNATSNeeds(t *testing.T) {
	guide, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "docs", "operations.md"))
	if err != nil {
		t.Fatal(err)
	}
	publish, subscribe := chartPermissions(t)
	for _, pattern := range append(publish, subscribe...) {
		if !strings.Contains(string(guide), "`"+pattern+"`") {
			t.Errorf("docs/operations.md does not name %s, which the chart allows the roles", pattern)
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

// A subject the chart does not allow is one nobody hears: NATS drops what is published on it, and the pod only logs it.
// The other way round, the user may do nothing the roles have no use for.
func TestTheChartAllowsTheSubjectsOfTheEventsAndNoOthers(t *testing.T) {
	id := uuid.MustParse("0193a5b0-7c1e-7000-8000-000000000001")
	events := []string{
		ToConversation(id, id), ToMember(id, id), ToSpace(id), ToGuests(id), ToAccount(id), ToTyping(id, id), ToPresence(id),
		SessionEnded(id), TokenEnded(id),
	}
	stream := "KV_" + presenceBucket
	publish, subscribe := chartPermissions(t)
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
			if !slices.ContainsFunc(c.subjects, func(subject string) bool { return covers(pattern, subject) }) {
				t.Errorf("the chart lets the roles %s to %s, which none of them uses", c.what, pattern)
			}
		}
	}
}
