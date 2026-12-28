package spaces

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The emoji of a space (docs/specification.md 3.28): a name and a picture the server wrote itself. A message carries
// one as the token <:emoji id>, so that it does not depend on the name (internal/chat), and a reaction is one emoji or
// one such token. Removing an emoji frees its name; its row stays for what used it until emoji_cleanup deletes it. An
// animated one has its GIF next to the still picture, and only its own route and the export read those bytes.

// Limits of the emoji of a space. Clients read them from x-limits.
const (
	MaxCustomEmojiPerSpace   = 500
	MinCustomEmojiNameLength = 2
	MaxCustomEmojiNameLength = 32
)

// emojiNameTaken reports whether err is the refusal of a name that another emoji of the space has.
func emojiNameTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "custom_emoji_name_idx"
}

// emojiNameRune is what a name is made of: lowercase letters, digits, - and _.
func emojiNameRune(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-'
}

// checkEmojiName checks the name of an emoji as it is typed between the colons: nothing is trimmed or changed.
func checkEmojiName(fields *validate.Fields, name string) string {
	length := utf8.RuneCountInString(name)
	switch {
	case length == 0:
		fields.Add("name", apierror.FieldRequired)
	case strings.IndexFunc(name, func(r rune) bool { return !emojiNameRune(r) }) >= 0:
		fields.Add("name", apierror.FieldInvalid)
	case length < MinCustomEmojiNameLength:
		fields.Add("name", apierror.FieldTooShort)
	case length > MaxCustomEmojiNameLength:
		fields.Add("name", apierror.FieldTooLong)
	}
	return name
}

func customEmojiView(spaceID, id uuid.UUID, name string, imageID uuid.UUID, animated bool, createdBy uuid.UUID, createdAt time.Time) openapi.CustomEmoji {
	return openapi.CustomEmoji{
		Id:           id,
		Name:         name,
		ImageUrl:     urls.CustomEmojiImage(spaceID.String(), id.String(), imageID.String()),
		AnimationUrl: urls.CustomEmojiAnimation(spaceID.String(), id.String(), imageID.String(), animated),
		CreatedBy:    createdBy,
		CreatedAt:    createdAt,
	}
}

// emojiChanged tells the members and the guests of a space that an emoji came or went: the picker of everybody reads
// the emoji, guests' included.
func emojiChanged(outbox *tenant.Outbox, spaceID uuid.UUID) {
	event := openapi.SpaceChangedEvent{Type: openapi.EmojiChanged, SpaceId: spaceID}
	outbox.Emit(events.ToSpace(spaceID), event)
	outbox.Emit(events.ToGuests(spaceID), event)
}

func recordEmoji(ctx context.Context, scope *tenant.Scope, action string, emojiID uuid.UUID, name string) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     action,
		Actor:      scope.Member.ID,
		TargetType: audit.TargetEmoji,
		Target:     emojiID,
		Data:       map[string]any{"name": name},
	})
}

type emojiCursor struct {
	Name string `json:"n"`
}

// ListCustomEmoji returns a page of the emoji of a space that are not removed, by name. Every member and guest sees
// them: whoever may write uses them.
func (s *Service) ListCustomEmoji(ctx context.Context, actor Actor, spaceID uuid.UUID, cursor *string, limit *int) (openapi.CustomEmojiList, error) {
	var list openapi.CustomEmojiList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position emojiCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.CustomEmojiList{Items: []openapi.CustomEmoji{}}
		rows, err := scope.Queries.ListCustomEmoji(ctx, dbgen.ListCustomEmojiParams{
			SpaceID: spaceID, AfterName: position.Name, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list emoji: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			list.Items = append(list.Items, customEmojiView(spaceID, row.ID, row.Name, row.ImageID, row.Animated, row.CreatedBy, row.CreatedAt))
		}
		if more {
			list.NextCursor, err = page.Encode(emojiCursor{Name: rows[len(rows)-1].Name})
		}
		return err
	})
	return list, err
}

// GetCustomEmoji returns an emoji of the space that is not removed.
func (s *Service) GetCustomEmoji(ctx context.Context, actor Actor, spaceID, emojiID uuid.UUID) (openapi.CustomEmoji, error) {
	var view openapi.CustomEmoji
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetCustomEmoji(ctx, dbgen.GetCustomEmojiParams{SpaceID: spaceID, ID: emojiID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load emoji: %w", err)
		}
		view = customEmojiView(spaceID, row.ID, row.Name, row.ImageID, row.Animated, row.CreatedBy, row.CreatedAt)
		return nil
	})
	return view, err
}

// CustomEmojiByName returns the ID of the emoji a name between colons stands for in the space.
func (s *Service) CustomEmojiByName(ctx context.Context, actor Actor, spaceID uuid.UUID, name string) (uuid.UUID, error) {
	var id uuid.UUID
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		var err error
		id, err = scope.Queries.GetCustomEmojiByName(ctx, dbgen.GetCustomEmojiByNameParams{SpaceID: spaceID, Name: name})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("look up emoji by name: %w", err)
		}
		return nil
	})
	return id, err
}

func mayAddEmoji(scope *tenant.Scope) error {
	if !scope.Member.Can(authz.AddEmoji, scope.Settings()) {
		return apierror.Forbidden()
	}
	return nil
}

// CreateCustomEmoji adds an emoji with the uploaded picture, which the server writes anew as a PNG and, if it is
// animated, as a GIF as well. Owners and admins add emoji, members while the space lets them.
func (s *Service) CreateCustomEmoji(ctx context.Context, actor Actor, spaceID uuid.UUID, name string, upload []byte) (openapi.CustomEmoji, error) {
	fields := &validate.Fields{}
	name = checkEmojiName(fields, name)
	if err := fields.Err(); err != nil {
		return openapi.CustomEmoji{}, err
	}
	if err := s.mayStorePicture(ctx, actor, spaceID, mayAddEmoji); err != nil {
		return openapi.CustomEmoji{}, err
	}
	picture, err := pictures.NewEmoji(ctx, upload)
	if err != nil {
		return openapi.CustomEmoji{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.CustomEmoji{}, err
	}
	var view openapi.CustomEmoji
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Behind the lock the count of emoji cannot change underneath.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := mayAddEmoji(scope); err != nil {
			return err
		}
		count, err := scope.Queries.CountCustomEmoji(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count emoji: %w", err)
		}
		if count >= MaxCustomEmojiPerSpace {
			return apierror.LimitReached("a space has at most 500 emoji")
		}
		row, err := scope.Queries.CreateCustomEmoji(ctx, dbgen.CreateCustomEmojiParams{
			SpaceID: spaceID, ID: id, Name: name, ImageID: picture.ID, MediaType: picture.ContentType, Data: picture.Data,
			Animation: picture.Animation, CreatedBy: scope.Member.ID,
		})
		if emojiNameTaken(err) {
			return apierror.EmojiNameTaken()
		}
		if err != nil {
			return fmt.Errorf("create emoji: %w", err)
		}
		if err := recordEmoji(ctx, scope, audit.EmojiCreated, id, name); err != nil {
			return err
		}
		emojiChanged(scope.Outbox, spaceID)
		view = customEmojiView(spaceID, row.ID, row.Name, row.ImageID, row.Animated, row.CreatedBy, row.CreatedAt)
		return nil
	})
	return view, err
}

// RemoveCustomEmoji removes an emoji: its name is free again, and what used it keeps showing it. Whoever added it
// removes it, and so do owners and admins.
func (s *Service) RemoveCustomEmoji(ctx context.Context, actor Actor, spaceID, emojiID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// What scope knows of who acts is as of the lock: rights are checked after it.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.SeesWholeSpace() {
			return apierror.Forbidden()
		}
		emoji, err := scope.Queries.LockCustomEmoji(ctx, dbgen.LockCustomEmojiParams{SpaceID: spaceID, ID: emojiID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock emoji: %w", err)
		}
		if !scope.Member.CanRemoveEmoji(emoji.CreatedBy) {
			return apierror.Forbidden()
		}
		if err := scope.Queries.RemoveCustomEmoji(ctx, dbgen.RemoveCustomEmojiParams{SpaceID: spaceID, ID: emojiID}); err != nil {
			return fmt.Errorf("remove emoji: %w", err)
		}
		if err := recordEmoji(ctx, scope, audit.EmojiRemoved, emojiID, emoji.Name); err != nil {
			return err
		}
		emojiChanged(scope.Outbox, spaceID)
		return nil
	})
}

// CustomEmojiImage returns the picture of an emoji for a member or guest of the space, also of a removed one as long as
// it is kept: messages and reactions that used it still show it.
func (s *Service) CustomEmojiImage(ctx context.Context, actor Actor, spaceID, emojiID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetCustomEmojiImage(ctx, dbgen.GetCustomEmojiImageParams{SpaceID: spaceID, ID: emojiID})
		picture, err = pictureOf(row.ImageID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}

// CustomEmojiAnimation returns an emoji as it moves, for whom and for how long CustomEmojiImage returns its picture. One
// that stands still has none.
func (s *Service) CustomEmojiAnimation(ctx context.Context, actor Actor, spaceID, emojiID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetCustomEmojiAnimation(ctx, dbgen.GetCustomEmojiAnimationParams{SpaceID: spaceID, ID: emojiID})
		picture, err = pictureOf(row.ImageID, imaging.TypeGIF, row.Animation, err)
		return err
	})
	return picture, err
}
