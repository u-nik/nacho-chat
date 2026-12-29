package spaces

import (
	"slices"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/locale"
)

func TestTheSearchOfANewSpaceStemsInTheLanguageOfItsCreator(t *testing.T) {
	for language, want := range map[string]string{locale.German: "de", locale.English: "en", "tlh": "en"} {
		if got := searchLanguage(language); got != want {
			t.Errorf("searchLanguage(%q) = %q, want %q", language, got, want)
		}
	}
}

// What the clients call the built-in roles is reserved in every language, also in one that somebody else reads.
func TestTheNamesOfTheBuiltInRolesAreReservedInEveryLanguage(t *testing.T) {
	for _, name := range []string{"owner", "admin", "member", "guest", "mitglied", "gast"} {
		if !slices.Contains(reservedRoleNames, name) {
			t.Errorf("a role of the space may be called %q", name)
		}
	}
}
