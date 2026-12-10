package apidoc

import (
	"os"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

type description struct {
	Paths      map[string]map[string]yaml.Node `yaml:"paths"`
	Components map[string]yaml.Node            `yaml:"components"`
}

func operations(t *testing.T, raw []byte) (all, internal map[string]bool, doc description) {
	t.Helper()
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	all, internal = map[string]bool{}, map[string]bool{}
	for _, entries := range doc.Paths {
		for method, node := range entries {
			if !methods[method] {
				continue
			}
			var op struct {
				ID        string `yaml:"operationId"`
				Stability string `yaml:"x-stability"`
			}
			if err := node.Decode(&op); err != nil {
				t.Fatal(err)
			}
			all[op.ID] = true
			if op.Stability == "internal" {
				internal[op.ID] = true
			}
		}
	}
	return all, internal, doc
}

// The published description is the one of the repository without what is marked internal: every other
// operation and every component stays.
func TestThePublishedDescriptionLeavesOutWhatIsInternal(t *testing.T) {
	raw, err := os.ReadFile("../../openapi/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	all, internal, source := operations(t, raw)
	if len(internal) == 0 {
		t.Fatal("no operation is marked x-stability: internal; the test would prove nothing")
	}
	published, err := Published(raw)
	if err != nil {
		t.Fatal(err)
	}
	kept, stillInternal, doc := operations(t, published)
	if len(stillInternal) != 0 {
		t.Errorf("the published description keeps internal operations: %v", stillInternal)
	}
	for id := range all {
		if kept[id] == internal[id] {
			t.Errorf("%s: published %v, internal %v", id, kept[id], internal[id])
		}
	}
	for path, entries := range doc.Paths {
		if !strings.HasPrefix(path, "/api/") || len(entries) == 0 {
			t.Errorf("the published description has the path %s with %d entries", path, len(entries))
		}
	}
	if len(doc.Components) != len(source.Components) {
		t.Errorf("components: %d published, %d in the source", len(doc.Components), len(source.Components))
	}
}

func TestADescriptionWithoutPathsIsRefused(t *testing.T) {
	for _, raw := range []string{"openapi: 3.0.3\n", "- a list\n", "paths: []\n"} {
		if _, err := Published([]byte(raw)); err == nil {
			t.Errorf("Published(%q) returned no error", raw)
		}
	}
}
