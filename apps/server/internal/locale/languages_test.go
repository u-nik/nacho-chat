package locale

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// The web client matches the languages of the browser against the same examples (apps/web/tests/unit/locale.test.mjs):
// whoever reads the interface in a language gets the e-mails in it as well.
func TestALanguageIsMatchedLikeInTheWebClient(t *testing.T) {
	raw, err := os.ReadFile("testdata/languages.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples []struct {
		Name    string   `json:"name"`
		Offered []string `json:"offered"`
		Wanted  []string `json:"wanted"`
		Gets    string   `json:"gets"`
	}
	if err := json.Unmarshal(raw, &examples); err != nil {
		t.Fatal(err)
	}
	if len(examples) < 10 {
		t.Fatalf("only %d examples", len(examples))
	}
	for _, example := range examples {
		t.Run(example.Name, func(t *testing.T) {
			// A browser lists its languages from the most liked to the least; the order in the header says nothing.
			var ranked []string
			for i, name := range example.Wanted {
				ranked = append(ranked, fmt.Sprintf("%s;q=%.2f", name, 1-float64(i)/10))
			}
			listed := strings.Join(ranked, ", ")
			slices.Reverse(ranked)
			for _, header := range []string{listed, strings.Join(ranked, ",")} {
				if got := preferred(offers(example.Offered), header); got != example.Gets {
					t.Errorf("%q gets %q of %v, want %q", header, got, example.Offered, example.Gets)
				}
			}
		})
	}
}

// The API description names the languages for the clients, and the web client is held to it as well
// (apps/web/tests/unit/locale.test.mjs).
func TestTheAPIDescriptionNamesTheLanguages(t *testing.T) {
	raw, err := os.ReadFile("../../openapi/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var description struct {
		Components struct {
			Schemas struct {
				Locale struct {
					Enum []string `yaml:"enum"`
				} `yaml:"Locale"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &description); err != nil {
		t.Fatal(err)
	}
	named := slices.Sorted(slices.Values(description.Components.Schemas.Locale.Enum))
	known := slices.Sorted(slices.Values(append([]string{Auto}, Languages...)))
	if !slices.Equal(named, known) {
		t.Errorf("the API description names %v, the server knows %v", named, known)
	}
	for _, name := range named {
		if !IsSetting(name) {
			t.Errorf("an account cannot choose %q", name)
		}
	}
}
