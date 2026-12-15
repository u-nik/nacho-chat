package spaces

import (
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The colors of one's own in a space (docs/specification.md 3.16) belong to the membership. They are stored as
// the share code writes them: Navigation, Selected, Accent and Background in lower case, separated by commas.

// checkedColors checks the four colors and returns them as they are stored.
func checkedColors(fields *validate.Fields, colors openapi.ThemeColors) string {
	return strings.Join([]string{
		fields.Color("colors.navigation", colors.Navigation),
		fields.Color("colors.selected", colors.Selected),
		fields.Color("colors.accent", colors.Accent),
		fields.Color("colors.background", colors.Background),
	}, ",")
}

// colorsView returns the stored colors for the API; nil without. The column takes nothing else than four colors
// (migration 00025), so a value of another shape does not occur.
func colorsView(stored *string) *openapi.ThemeColors {
	if stored == nil {
		return nil
	}
	parts := strings.Split(*stored, ",")
	if len(parts) != 4 {
		return nil
	}
	return &openapi.ThemeColors{Navigation: parts[0], Selected: parts[1], Accent: parts[2], Background: parts[3]}
}
