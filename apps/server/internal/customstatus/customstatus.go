// Package customstatus answers one question (docs/specification.md 3.13): which status of their own does a member have
// at a moment. Every answer that shows a member asks here, so that a status whose end has come is gone everywhere at
// that moment, whether or not the job that clears it has run (internal/spaces).
package customstatus

import (
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

const (
	// MaxLength is the longest text of a status in characters, MaxDays how many days ahead it ends at most. Clients read
	// both from x-limits of openapi/openapi.yaml.
	MaxLength = 100
	MaxDays   = 366

	// DefaultEmoji is what a status shows whose member chose no emoji, or one the space has removed since.
	DefaultEmoji = "💬"
)

// Row is what a query reads about the status of a member.
type Row struct {
	// Emoji is empty for a member without a status.
	Emoji string
	Text  string
	Until *time.Time
	// EmojiID, EmojiName and EmojiImage are the emoji of the space that takes the place of Emoji; nil without one, and
	// once the space has removed it.
	EmojiID    *uuid.UUID
	EmojiName  *string
	EmojiImage *uuid.UUID
	// EmojiAnimated says whether that emoji moves.
	EmojiAnimated bool
}

// View returns the status as the API shows it at a moment; nil if there is none to show: the member has set none, it
// has ended, or they are not an active member of the space.
func (r Row) View(spaceID uuid.UUID, active bool, now time.Time) *openapi.CustomStatus {
	if r.Emoji == "" || !active || (r.Until != nil && !now.Before(*r.Until)) {
		return nil
	}
	view := openapi.CustomStatus{Emoji: r.Emoji, Text: r.Text, ExpiresAt: r.Until}
	if r.EmojiID != nil && r.EmojiName != nil && r.EmojiImage != nil {
		view.Emoji = "<:" + r.EmojiID.String() + ">"
		view.CustomEmoji = &openapi.CustomEmojiRef{
			Id: *r.EmojiID, Name: *r.EmojiName, ImageUrl: urls.CustomEmojiImage(spaceID.String(), r.EmojiID.String(), r.EmojiImage.String()),
			AnimationUrl: urls.CustomEmojiAnimation(spaceID.String(), r.EmojiID.String(), r.EmojiImage.String(), r.EmojiAnimated),
		}
	}
	return &view
}
