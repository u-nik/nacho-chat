//go:build integration

package api_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/gif"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// addEmoji uploads the picture of an emoji the way the web client does: the name in the query, the picture as the body.
func (a *app) addEmoji(t *testing.T, who *person, space openapi.Space, name string, picture []byte) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/octet-stream"
	return a.request(t, who.client, http.MethodPost, spacePath(space, "/emoji?name="+url.QueryEscape(name)), header, bytes.NewReader(picture))
}

func (a *app) customEmoji(t *testing.T, who *person, space openapi.Space, name string, picture []byte) openapi.CustomEmoji {
	t.Helper()
	return into[openapi.CustomEmoji](t, a.addEmoji(t, who, space, name, picture), http.StatusCreated)
}

func (a *app) emojiNames(t *testing.T, who *person, space openapi.Space) []string {
	t.Helper()
	list := into[openapi.CustomEmojiList](t, a.call(t, who, http.MethodGet, spacePath(space, "/emoji?limit=100"), nil), http.StatusOK)
	names := []string{}
	for _, emoji := range list.Items {
		names = append(names, emoji.Name)
	}
	return names
}

// moving is an animated GIF within the limits of an emoji: red, then green, 16 by 8 pixels.
func moving() []byte {
	return imagingtest.Animation(16, 8,
		imagingtest.Frame{Width: 16, Height: 8, Delay: 10, Colour: 1}, imagingtest.Frame{Width: 16, Height: 8, Delay: 20, Colour: 2})
}

// moves fetches the animation of an emoji and returns its answer and its frames.
func (a *app) moves(t *testing.T, who *person, address string) (answer, *gif.GIF) {
	t.Helper()
	got := a.call(t, who, http.MethodGet, address, nil)
	if got.status != http.StatusOK {
		t.Fatalf("%s: status %d, body %q", address, got.status, got.body)
	}
	animation, err := gif.DecodeAll(strings.NewReader(string(got.body)))
	if err != nil {
		t.Fatalf("%s: %v", address, err)
	}
	return got, animation
}

func emojiToken(id uuid.UUID) string {
	return "<:" + id.String() + ">"
}

// reactWith puts a reaction on a message, the emoji escaped for the path as a browser does.
func (a *app) reactWith(t *testing.T, who *person, space openapi.Space, conversation, message uuid.UUID, emoji string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, messagePath(space, conversation, message)+"/reactions/"+url.PathEscape(emoji), nil)
}

// customEmojiOf returns the names of the emoji of the space a message shows.
func customEmojiOf(message openapi.Message) []string {
	names := []string{}
	if message.CustomEmoji != nil {
		for _, emoji := range *message.CustomEmoji {
			names = append(names, emoji.Name)
		}
	}
	return names
}

// cleanUpEmoji runs the job that deletes removed emoji nothing refers to, the way worker does.
func (a *app) cleanUpEmoji(t *testing.T) {
	t.Helper()
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	if err := spaces.NewEmojiCleanupWorker(tenants).Work(context.Background(), &river.Job[spaces.EmojiCleanupArgs]{}); err != nil {
		t.Fatal(err)
	}
}

// An emoji is added with a name and a picture, which the server writes anew as a PNG that fits 128 by 128 pixels. Every
// member lists it; a name is taken once among the emoji that are not removed, and removing one frees it
// (docs/specification.md 3.28).
func TestAnEmojiIsAddedListedAndRemovedAndItsNameIsFreedAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")

	created := a.addEmoji(t, ada, acme, "party_parrot", asJPEG(t, plain(400, 200, color.NRGBA{R: 200, A: 255})))
	parrot := into[openapi.CustomEmoji](t, created, http.StatusCreated)
	if location := created.header.Get("Location"); location != spacePath(acme, "/emoji/", parrot.Id.String()) {
		t.Errorf("Location = %q", location)
	}
	if parrot.Name != "party_parrot" || parrot.CreatedBy != a.mainMember(t, ada, acme) ||
		!strings.HasPrefix(parrot.ImageUrl, spacePath(acme, "/emoji/", parrot.Id.String(), "/image?v=")) {
		t.Errorf("created emoji = %+v", parrot)
	}
	got, size := a.shown(t, bob, parrot.ImageUrl)
	if got.status != http.StatusOK || got.header.Get("Content-Type") != "image/png" || size != image.Pt(128, 64) {
		t.Fatalf("the picture: status %d, %s, size %v, want a PNG of 128 by 64", got.status, got.header.Get("Content-Type"), size)
	}
	if keep := got.header.Get("Cache-Control"); keep != "private, max-age=31536000, immutable" {
		t.Errorf("asked for by its version, the picture comes with Cache-Control %q", keep)
	}
	if got := into[openapi.CustomEmoji](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/emoji/", parrot.Id.String()), nil), http.StatusOK); got.Id != parrot.Id || got.Name != parrot.Name || got.ImageUrl != parrot.ImageUrl {
		t.Errorf("bob reads %+v, created was %+v", got, parrot)
	}
	a.customEmoji(t, bob, acme, "ack", asPNG(t, plain(16, 16, color.NRGBA{G: 200, A: 255})))
	if names := a.emojiNames(t, bob, acme); !slices.Equal(names, []string{"ack", "party_parrot"}) {
		t.Errorf("bob lists %v", names)
	}
	// The list pages by name.
	first := into[openapi.CustomEmojiList](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/emoji?limit=1"), nil), http.StatusOK)
	if len(first.Items) != 1 || first.Items[0].Name != "ack" || first.NextCursor == nil {
		t.Fatalf("the first page = %+v", first)
	}
	second := into[openapi.CustomEmojiList](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/emoji?limit=1&cursor="+url.QueryEscape(*first.NextCursor)), nil), http.StatusOK)
	if len(second.Items) != 1 || second.Items[0].Name != "party_parrot" || second.NextCursor != nil {
		t.Fatalf("the second page = %+v", second)
	}

	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))
	if got := a.addEmoji(t, bob, acme, "party_parrot", picture); !got.failed(t, http.StatusConflict, "emoji_name_taken") {
		t.Errorf("a name that is taken: status %d, body %q", got.status, got.body)
	}
	for _, name := range []string{"", "a", strings.Repeat("x", 33), "Party", "party parrot", "party:parrot", "ünicode", "😀"} {
		got := a.addEmoji(t, bob, acme, name, picture)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || len(got.fields(t)) != 1 || !strings.HasPrefix(got.fields(t)[0], "name: ") {
			t.Errorf("the name %q: status %d, body %q", name, got.status, got.body)
		}
	}
	for _, name := range []string{"ok", strings.Repeat("x", 32), "a-b_c9"} {
		a.customEmoji(t, bob, acme, name, picture)
	}

	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", parrot.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", parrot.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("removing it twice: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodGet, spacePath(acme, "/emoji/", parrot.Id.String()), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("reading a removed emoji: status %d, body %q", got.status, got.body)
	}
	if names := a.emojiNames(t, bob, acme); slices.Contains(names, "party_parrot") {
		t.Errorf("a removed emoji is listed: %v", names)
	}
	again := a.customEmoji(t, bob, acme, "party_parrot", picture)
	if again.Id == parrot.Id {
		t.Error("the name came back with the removed emoji")
	}
	// The removed one is kept until nothing refers to it: its picture still answers.
	if got := a.call(t, bob, http.MethodGet, parrot.ImageUrl, nil); got.status != http.StatusOK {
		t.Errorf("the picture of a removed emoji: status %d", got.status)
	}

	entries := a.allAuditEvents(t, ada, acme, "?action=emoji.created&action=emoji.removed", 100)
	var described []string
	for _, entry := range entries {
		described = append(described, string(entry.Action)+" "+entry.Data["name"].(string)+" "+*entry.Target.Name)
	}
	if want := "emoji.removed party_parrot party_parrot"; len(described) != 7 || described[1] != want {
		t.Errorf("the audit log holds %v, want the removal second to last of 7: %q", described, want)
	}
}

// Who may add emoji is a setting of the space: every member by default, or only owners and admins. Whoever added an
// emoji removes it whatever the setting says, and owners and admins remove every emoji; a guest uses the emoji of the
// space but adds and removes none.
func TestWhoMayAddEmojiIsASettingAndWhoAddedOneMayRemoveIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan, gil := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	a.join(t, ada, acme, dan, "member")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.guest(t, ada, acme, gil, lobby.Id)
	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))

	if !into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK).Settings.MembersMayAddEmoji {
		t.Fatal("members may not add emoji in a new space")
	}
	bobs := a.customEmoji(t, bob, acme, "bobs", picture)
	if got := a.addEmoji(t, gil, acme, "gils", picture); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a guest adds an emoji: status %d, body %q", got.status, got.body)
	}
	if names := a.emojiNames(t, gil, acme); !slices.Equal(names, []string{"bobs"}) {
		t.Errorf("the guest lists %v", names)
	}
	if got := a.call(t, gil, http.MethodGet, bobs.ImageUrl, nil); got.status != http.StatusOK {
		t.Errorf("the guest asks for the picture: status %d", got.status)
	}

	a.spaceSettings(t, ada, acme, object{"membersMayAddEmoji": false})
	if got := a.addEmoji(t, bob, acme, "more", picture); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member adds an emoji against the setting: status %d, body %q", got.status, got.body)
	}
	cys := a.customEmoji(t, cy, acme, "cys", picture)
	for name, who := range map[string]*person{"another member": dan, "the guest": gil} {
		if got := a.call(t, who, http.MethodDelete, spacePath(acme, "/emoji/", bobs.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s removes the emoji of somebody else: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, bob, http.MethodDelete, spacePath(acme, "/emoji/", cys.Id.String()), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member removes the emoji of an admin: status %d, body %q", got.status, got.body)
	}
	// The setting is off, and bob still removes his own.
	if got := a.call(t, bob, http.MethodDelete, spacePath(acme, "/emoji/", bobs.Id.String()), nil); got.status != http.StatusNoContent {
		t.Errorf("bob removes his own emoji: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, cy, http.MethodDelete, spacePath(acme, "/emoji/", cys.Id.String()), nil); got.status != http.StatusNoContent {
		t.Errorf("an admin removes an emoji: status %d, body %q", got.status, got.body)
	}
	a.spaceSettings(t, ada, acme, object{"membersMayAddEmoji": true})
	dans := a.customEmoji(t, dan, acme, "dans", picture)
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", dans.Id.String()), nil); got.status != http.StatusNoContent {
		t.Errorf("the owner removes the emoji of a member: status %d, body %q", got.status, got.body)
	}
	if !slices.Contains(a.auditActions(t, ada, acme, "?action=space.updated"), "space.updated") {
		t.Error("the change of the setting is not in the audit log")
	}
}

// A space has at most 500 emoji that are not removed.
func TestASpaceHasAtMost500Emoji(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))
	// The removed one does not count; the others are put in past the API.
	removed := a.customEmoji(t, ada, acme, "gone", picture)
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", removed.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	a.sql(t, `
		insert into custom_emoji (space_id, id, name, image_id, media_type, data, created_by)
		select $1, gen_random_uuid(), 'e' || i, gen_random_uuid(), 'image/png', '\x00', m.id
		from generate_series(1, $2::integer) i
		cross join (select id from memberships where space_id = $1 limit 1) m`, acme.Id, spaces.MaxCustomEmojiPerSpace-1)
	a.customEmoji(t, ada, acme, "last", picture)
	if got := a.addEmoji(t, ada, acme, "one_more", picture); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("emoji beyond the limit: status %d, body %q", got.status, got.body)
	}
}

// The picture has at most 256 KiB and 1024 pixels a side, an animated GIF at most 100 frames of 128 pixels a side, in a
// format a browser shows; anything else is refused at the field image, and nothing is stored.
func TestAPictureThatIsTooLargeOrNoImageIsRefused(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	dots := func(count, side int) []byte {
		return imagingtest.Animation(side, side, slices.Repeat([]imagingtest.Frame{{Width: 1, Height: 1, Delay: 10, Colour: 1}}, count)...)
	}
	cases := []struct {
		name    string
		picture []byte
		want    string
	}{
		{"an animation of more than 100 frames", dots(101, 8), "image: invalid"},
		{"an animation of more than 128 pixels a side", dots(2, 129), "image: invalid"},
		{"an animation that is cut off in its second frame", moving()[:len(moving())-10], "image: invalid"},
		{"more than 256 KiB", asPNG(t, noise(300, 300)), "image: too_long"},
		{"no image", []byte("just some text"), "image: invalid"},
		{"more than 1024 pixels a side", asPNG(t, plain(1025, 10, color.NRGBA{A: 255})), "image: invalid"},
		{"a JPEG with too many scans", imagingtest.Progressive(256, 256, 101), "image: invalid"},
		{"nothing", []byte{}, "image: required"},
	}
	for _, c := range cases {
		if c.name == "more than 256 KiB" && len(c.picture) <= pictures.EmojiBytes {
			t.Fatalf("the noise has only %d bytes", len(c.picture))
		}
		got := a.addEmoji(t, ada, acme, "pic", c.picture)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{c.want}) {
			t.Errorf("%s: status %d, body %q, want %s", c.name, got.status, got.body, c.want)
		}
	}
	if names := a.emojiNames(t, ada, acme); len(names) != 0 {
		t.Errorf("refused pictures left the emoji %v", names)
	}
}

// An emoji of the space is a token in the text and a reaction. A token of the emoji of another space, or of none, stays
// text and is refused as a reaction. After the emoji is removed, what used it keeps showing it; a message written or a
// reaction given afterwards does not take it up (docs/specification.md 3.28).
func TestAnEmojiIsUsedInTextAndReactionsAndOutlivesItsRemovalWhereItWasUsed(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))
	parrot := a.customEmoji(t, ada, acme, "parrot", picture)
	foreign := a.customEmoji(t, eve, globex, "foreign", picture)

	said := a.say(t, bob, acme, general.Id, "look "+emojiToken(parrot.Id)+" and "+emojiToken(foreign.Id))
	if names := customEmojiOf(said); !slices.Equal(names, []string{"parrot"}) {
		t.Errorf("the message names the emoji %v, want only the one of the space", names)
	}
	if ref := (*said.CustomEmoji)[0]; ref.Id != parrot.Id || ref.ImageUrl != parrot.ImageUrl {
		t.Errorf("the message names %+v, the emoji is %+v", ref, parrot)
	}
	if !strings.Contains(said.Body, emojiToken(foreign.Id)) {
		t.Errorf("the token of another space's emoji went from the text: %q", said.Body)
	}

	reacted := a.reactWith(t, ada, acme, general.Id, said.Id, emojiToken(parrot.Id))
	shown := into[openapi.Message](t, reacted, http.StatusOK)
	if len(shown.Reactions) != 1 || shown.Reactions[0].Emoji != emojiToken(parrot.Id) || shown.Reactions[0].Count != 1 {
		t.Errorf("the reactions are %+v", shown.Reactions)
	}
	for name, emoji := range map[string]string{
		"an emoji of another space": emojiToken(foreign.Id),
		"an emoji that never was":   emojiToken(uuid.New()),
		"a token and more":          emojiToken(parrot.Id) + "x",
		"an upper-case token":       "<:" + strings.ToUpper(parrot.Id.String()) + ">",
	} {
		if got := a.reactWith(t, bob, acme, general.Id, said.Id, emoji); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s as a reaction: status %d, body %q", name, got.status, got.body)
		}
	}
	// A message whose only emoji is a reaction names it as well.
	plainSaid := a.say(t, ada, acme, general.Id, "no emoji here")
	if got := into[openapi.Message](t, a.reactWith(t, bob, acme, general.Id, plainSaid.Id, emojiToken(parrot.Id)), http.StatusOK); !slices.Equal(customEmojiOf(got), []string{"parrot"}) {
		t.Errorf("a message with the emoji as a reaction names %v", customEmojiOf(got))
	}

	a.removeEmoji(t, ada, acme, parrot.Id)
	later := a.say(t, bob, acme, general.Id, "again "+emojiToken(parrot.Id))
	history := a.history(t, bob, acme, general.Id, "")
	for _, message := range history {
		want := []string{"parrot"}
		if message.Id == later.Id {
			want = []string{}
		}
		if message.Id != said.Id && message.Id != plainSaid.Id && message.Id != later.Id {
			continue
		}
		if names := customEmojiOf(message); !slices.Equal(names, want) {
			t.Errorf("%q names the emoji %v after its removal, want %v", message.Body, names, want)
		}
	}
	if got := a.reactWith(t, bob, acme, general.Id, said.Id, emojiToken(parrot.Id)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a removed emoji as a new reaction: status %d, body %q", got.status, got.body)
	}
	// Taking a reaction back works for a removed emoji as well.
	if got := a.call(t, ada, http.MethodDelete, messagePath(acme, general.Id, said.Id)+"/reactions/"+url.PathEscape(emojiToken(parrot.Id)), nil); got.status != http.StatusNoContent {
		t.Errorf("take back the reaction: status %d, body %q", got.status, got.body)
	}

	// The cleanup leaves it while a message or a reaction refers to it, also after a day.
	a.cleanUpEmoji(t)
	if got := a.call(t, bob, http.MethodGet, parrot.ImageUrl, nil); got.status != http.StatusOK {
		t.Fatalf("the picture of an emoji still in use after the cleanup: status %d", got.status)
	}
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, said.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the message: status %d, body %q", got.status, got.body)
	}
	a.cleanUpEmoji(t)
	if got := a.call(t, bob, http.MethodGet, parrot.ImageUrl, nil); got.status != http.StatusOK {
		t.Fatalf("the picture of an emoji still a reaction after the cleanup: status %d", got.status)
	}
	if got := a.call(t, bob, http.MethodDelete, messagePath(acme, general.Id, plainSaid.Id)+"/reactions/"+url.PathEscape(emojiToken(parrot.Id)), nil); got.status != http.StatusNoContent {
		t.Fatalf("take back the last reaction: status %d, body %q", got.status, got.body)
	}
	a.cleanUpEmoji(t)
	if got := a.call(t, bob, http.MethodGet, parrot.ImageUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture of an emoji nothing refers to after the cleanup: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, `select count(*) from custom_emoji where id = $1`, parrot.Id); n != 0 {
		t.Errorf("the emoji is still stored %d times", n)
	}
	if n := a.count(t, `select count(*) from custom_emoji_uses where emoji_id = $1`, parrot.Id); n != 0 {
		t.Errorf("%d notes of its uses are left", n)
	}
	// A message that uses it now shows its token as text.
	if names := customEmojiOf(a.message(t, bob, acme, general.Id, later.Id)); len(names) != 0 {
		t.Errorf("a token whose emoji is gone names %v", names)
	}
}

// The text of a notification shows an emoji of the space by its name, as the e-mail would.
func TestANotificationShowsTheNameOfAnEmoji(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	parrot := a.customEmoji(t, ada, acme, "parrot", asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255})))
	said := a.say(t, ada, acme, general.Id, "<@"+bobMember.Id.String()+"> look "+emojiToken(parrot.Id))
	a.notify(t, acme, said.Id, 100)
	shown := into[openapi.Notification](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/notifications/", said.Id.String()), nil), http.StatusOK)
	if shown.Body != "@Bob look :parrot:" {
		t.Errorf("the notification says %q", shown.Body)
	}
}

// An emoji of one space means nothing in the other space of a shared channel: the copy shows its name, and a reaction
// with it stays in its own space, while a Unicode reaction next to it is copied (docs/specification.md 3.27, 3.28).
func TestASharedChannelShowsAnEmojiOfTheOtherSpaceByItsName(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	parrot := a.customEmoji(t, s.ada, s.acme, "parrot", asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255})))
	said := a.say(t, s.ada, s.acme, s.launch.Id, "look "+emojiToken(parrot.Id))
	copy := a.copied(t, s.tim, s.globex, s.copy.Id, "the message in globex", saying("look :parrot:"))
	if names := customEmojiOf(copy); len(names) != 0 {
		t.Errorf("the copy names the emoji %v", names)
	}
	if got := a.reactWith(t, s.mia, s.acme, s.launch.Id, said.Id, emojiToken(parrot.Id)); got.status != http.StatusOK {
		t.Fatalf("react with the emoji: status %d, body %q", got.status, got.body)
	}
	if got := a.reactWith(t, s.mia, s.acme, s.launch.Id, said.Id, "👍"); got.status != http.StatusOK {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	a.copied(t, s.tim, s.globex, s.copy.Id, "the reactions in globex", func(message openapi.Message) bool {
		return message.Id == copy.Id && len(message.Reactions) == 1 && message.Reactions[0].Emoji == "👍"
	})
}

// Adding and removing an emoji tells everybody in the space, guests included: their pickers read the emoji. Nobody
// outside the space hears of it.
func TestEverybodyInTheSpaceHearsThatTheEmojiChanged(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	l := a.startRealtime(t)
	ada, bob, gil, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "gil"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.space(t, eve, "globex")
	a.join(t, ada, acme, bob, "member")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.guest(t, ada, acme, gil, lobby.Id)
	tabs := []*tab{l.open(t, bob), l.open(t, gil)}
	outsider := l.open(t, eve)

	parrot := a.customEmoji(t, ada, acme, "parrot", asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255})))
	for _, opened := range tabs {
		if heard := opened.hears(t, "emoji.changed")[0]; heard.SpaceID != acme.Id {
			t.Errorf("%s heard of the emoji of %s", opened.who.name, heard.SpaceID)
		}
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", parrot.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	for _, opened := range tabs {
		opened.hears(t, "emoji.changed")
	}
	l.quiet(t, append(tabs, outsider)...)
}

// A GIF of several frames keeps moving: the emoji, and the message, the reaction and the list that show it, name its
// animation beside the still picture. Everybody who sees the emoji fetches both, a guest and a script with a token
// included, and nobody else does; an emoji that stands still has none (docs/specification.md 3.28).
func TestAnAnimatedEmojiIsKeptWithItsStillPictureAndNamedWhereverItIsShown(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, gil, eve := a.person(t, "ada"), a.person(t, "gil"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.guest(t, ada, acme, gil, lobby.Id)
	// What stands behind the frames goes, as everything does that is no part of the picture.
	party := a.customEmoji(t, ada, acme, "party", append(moving(), "a secret"...))
	still := a.customEmoji(t, ada, acme, "still", asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255})))
	single := a.customEmoji(t, ada, acme, "single", imagingtest.Animation(16, 8, imagingtest.Frame{Width: 16, Height: 8, Colour: 1}))

	if still.AnimationUrl != nil || single.AnimationUrl != nil {
		t.Errorf("emoji of one picture move: %v, %v", still.AnimationUrl, single.AnimationUrl)
	}
	if party.AnimationUrl == nil || !strings.HasPrefix(*party.AnimationUrl, spacePath(acme, "/emoji/", party.Id.String(), "/animation?v=")) {
		t.Fatalf("the animated emoji is %+v", party)
	}
	for who, asks := range map[string]*person{"the owner": ada, "a guest": gil} {
		got, animation := a.moves(t, asks, *party.AnimationUrl)
		if kind := got.header.Get("Content-Type"); kind != "image/gif" {
			t.Errorf("%s gets the animation as %s", who, kind)
		}
		if keep := got.header.Get("Cache-Control"); keep != "private, max-age=31536000, immutable" {
			t.Errorf("asked for by its version, %s gets the animation with Cache-Control %q", who, keep)
		}
		if len(animation.Image) != 2 || !slices.Equal(animation.Delay, []int{10, 20}) || animation.LoopCount != 0 || bytes.Contains(got.body, []byte("secret")) {
			t.Errorf("%s gets %d frames with the delays %v, repeated %d times", who, len(animation.Image), animation.Delay, animation.LoopCount)
		}
		picture, size := a.shown(t, asks, party.ImageUrl)
		if picture.header.Get("Content-Type") != "image/png" || size != image.Pt(16, 8) {
			t.Errorf("%s gets the still picture as %s of %v", who, picture.header.Get("Content-Type"), size)
		}
	}
	unversioned, _, _ := strings.Cut(*party.AnimationUrl, "?")
	if got, _ := a.moves(t, ada, unversioned); got.header.Get("Cache-Control") != "private, no-cache" {
		t.Errorf("asked for without its version, the animation comes with Cache-Control %q", got.header.Get("Cache-Control"))
	}

	for name, asks := range map[string]struct {
		who  *person
		path string
	}{
		"an emoji that stands still":           {ada, spacePath(acme, "/emoji/", still.Id.String(), "/animation")},
		"an emoji nobody added":                {ada, spacePath(acme, "/emoji/", uuid.NewString(), "/animation")},
		"a member of another space":            {eve, *party.AnimationUrl},
		"a member of another space, in theirs": {eve, spacePath(globex, "/emoji/", party.Id.String(), "/animation")},
	} {
		if got := a.call(t, asks.who, http.MethodGet, asks.path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}

	// A script reads the address of the animation and fetches it with its token.
	bot := a.bot(t, ada, acme, "Deploy")
	secret := a.token(t, ada, acme, bot.Id, "spaces:read").Secret
	list := into[openapi.CustomEmojiList](t, a.asBot(t, secret, http.MethodGet, spacePath(acme, "/emoji"), nil), http.StatusOK)
	listed := map[string]bool{}
	for _, emoji := range list.Items {
		listed[emoji.Name] = emoji.AnimationUrl != nil && *emoji.AnimationUrl == *party.AnimationUrl
	}
	if want := map[string]bool{"party": true, "still": false, "single": false}; !maps.Equal(listed, want) {
		t.Errorf("the bot lists whether each emoji moves as %v, want %v", listed, want)
	}
	if got := a.asBot(t, secret, http.MethodGet, *party.AnimationUrl, nil); got.status != http.StatusOK || got.header.Get("Content-Type") != "image/gif" {
		t.Errorf("the bot fetches the animation: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.CustomEmoji](t, a.call(t, gil, http.MethodGet, spacePath(acme, "/emoji/", party.Id.String()), nil), http.StatusOK); got.AnimationUrl == nil || *got.AnimationUrl != *party.AnimationUrl {
		t.Errorf("the emoji alone is %+v", got)
	}

	// A message names it for its text as for a reaction, also after the emoji was removed.
	said := a.say(t, ada, acme, lobby.Id, "look "+emojiToken(party.Id)+" and "+emojiToken(still.Id))
	reacted := a.say(t, ada, acme, lobby.Id, "no emoji here")
	if got := a.reactWith(t, gil, acme, lobby.Id, reacted.Id, emojiToken(party.Id)); got.status != http.StatusOK {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	movingIn := func(message openapi.Message) map[string]bool {
		found := map[string]bool{}
		for _, emoji := range *message.CustomEmoji {
			found[emoji.Name] = emoji.AnimationUrl != nil && *emoji.AnimationUrl == *party.AnimationUrl
		}
		return found
	}
	check := func(when string) {
		t.Helper()
		if got, want := movingIn(a.message(t, gil, acme, lobby.Id, said.Id)), map[string]bool{"party": true, "still": false}; !maps.Equal(got, want) {
			t.Errorf("%s, the text shows %v, want %v", when, got, want)
		}
		if got, want := movingIn(a.message(t, gil, acme, lobby.Id, reacted.Id)), map[string]bool{"party": true}; !maps.Equal(got, want) {
			t.Errorf("%s, the reaction shows %v, want %v", when, got, want)
		}
	}
	check("with the emoji there")
	a.removeEmoji(t, ada, acme, party.Id)
	a.cleanUpEmoji(t)
	check("after its removal")
	if _, animation := a.moves(t, gil, *party.AnimationUrl); len(animation.Image) != 2 {
		t.Errorf("the animation of a removed emoji has %d frames", len(animation.Image))
	}
}

// The export of a space carries its emoji with their pictures and animations, also a removed one that is still kept,
// which the messages of the file may show (docs/specification.md 3.15, 3.28).
func TestTheExportOfASpaceCarriesItsEmoji(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	general := a.mainChannel(t, ada, acme)
	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))
	parrot := a.customEmoji(t, ada, acme, "parrot", picture)
	taco := a.customEmoji(t, ada, acme, "taco", moving())
	a.say(t, ada, acme, general.Id, "lunch "+emojiToken(taco.Id))
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/emoji/", taco.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	export := exported[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme")
	if export.CustomEmoji == nil || len(*export.CustomEmoji) != 2 {
		t.Fatalf("the export carries the emoji %+v", export.CustomEmoji)
	}
	for _, emoji := range *export.CustomEmoji {
		if emoji.Image.MediaType != openapi.Imagepng || len(emoji.Image.Data) == 0 || emoji.CreatedBy != a.mainMember(t, ada, acme) {
			t.Errorf("%s is exported as %s with %d bytes by %s", emoji.Name, emoji.Image.MediaType, len(emoji.Image.Data), emoji.CreatedBy)
		}
		switch emoji.Id {
		case parrot.Id:
			if emoji.Name != "parrot" || emoji.RemovedAt != nil || emoji.Animation != nil {
				t.Errorf("parrot is exported as %+v", emoji)
			}
		case taco.Id:
			if emoji.Name != "taco" || emoji.RemovedAt == nil {
				t.Errorf("the removed taco is exported as %+v", emoji)
			}
			if emoji.Animation == nil || emoji.Animation.MediaType != openapi.Imagegif || !bytes.HasPrefix(emoji.Animation.Data, []byte("GIF89a")) {
				t.Errorf("the animation of taco is exported as %+v", emoji.Animation)
			}
		default:
			t.Errorf("the export carries an emoji nobody added: %+v", emoji)
		}
	}
}

// removeEmoji removes an emoji and moves its removal two days back: as far as emoji_cleanup goes, the day it waits has
// passed.
func (a *app) removeEmoji(t *testing.T, who *person, space openapi.Space, emoji uuid.UUID) {
	t.Helper()
	if got := a.call(t, who, http.MethodDelete, spacePath(space, "/emoji/", emoji.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	a.sql(t, `update custom_emoji set removed_at = now() - interval '2 days' where id = $1`, emoji)
}

// The text of a message alone keeps a removed emoji, and so does an edit that put the token into a message while the
// emoji was there: its use is noted with the edit. An edit that took the token out of the text lets the emoji go once no
// earlier text is kept that has it, although the note of its use is still there (docs/specification.md 3.28).
func TestTheTextOfAMessageAloneKeepsARemovedEmojiAsAnEditNotesIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	picture := asPNG(t, plain(8, 8, color.NRGBA{B: 200, A: 255}))
	parrot := a.customEmoji(t, ada, acme, "parrot", picture)
	taco := a.customEmoji(t, ada, acme, "taco", picture)
	pictureOf := func(emoji openapi.CustomEmoji) int {
		t.Helper()
		return a.call(t, bob, http.MethodGet, emoji.ImageUrl, nil).status
	}

	// Only the text of a message carries parrot: no reaction anywhere.
	written := a.say(t, bob, acme, general.Id, "only words "+emojiToken(parrot.Id))
	// taco comes into a message only through an edit.
	edited := a.say(t, bob, acme, general.Id, "hello")
	if names := customEmojiOf(a.edit(t, bob, acme, general.Id, edited.Id, "hello "+emojiToken(taco.Id))); !slices.Equal(names, []string{"taco"}) {
		t.Fatalf("the edited message names the emoji %v", names)
	}

	a.removeEmoji(t, ada, acme, parrot.Id)
	a.removeEmoji(t, ada, acme, taco.Id)
	a.cleanUpEmoji(t)
	for _, emoji := range []openapi.CustomEmoji{parrot, taco} {
		if status := pictureOf(emoji); status != http.StatusOK {
			t.Errorf("the picture of %s, which a text still carries, after the cleanup: status %d", emoji.Name, status)
		}
	}
	if names := customEmojiOf(a.message(t, bob, acme, general.Id, written.Id)); !slices.Equal(names, []string{"parrot"}) {
		t.Errorf("the message that wrote parrot names %v after its removal", names)
	}
	if names := customEmojiOf(a.message(t, bob, acme, general.Id, edited.Id)); !slices.Equal(names, []string{"taco"}) {
		t.Errorf("the message that got taco by an edit names %v after its removal", names)
	}

	// An edit takes parrot out of the text: what the message said before still carries it (3.7), until that goes as well.
	// Its use is still noted then, but nothing carries it any more.
	a.edit(t, bob, acme, general.Id, written.Id, "only words")
	a.cleanUpEmoji(t)
	if status := pictureOf(parrot); status != http.StatusOK {
		t.Errorf("the picture of parrot, which an earlier text still carries, after the cleanup: status %d", status)
	}
	a.sql(t, `delete from message_versions where message_id = $1`, written.Id)
	if n := a.count(t, `select count(*) from custom_emoji_uses where emoji_id = $1`, parrot.Id); n != 1 {
		t.Fatalf("%d notes of the use of parrot before the cleanup, want 1", n)
	}
	a.cleanUpEmoji(t)
	if got := a.call(t, bob, http.MethodGet, parrot.ImageUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture of parrot, which nothing carries any more, after the cleanup: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, `select count(*) from custom_emoji where id = $1`, parrot.Id); n != 0 {
		t.Errorf("parrot is still stored %d times", n)
	}
	if status := pictureOf(taco); status != http.StatusOK {
		t.Errorf("the picture of taco after the second cleanup: status %d", status)
	}
}
