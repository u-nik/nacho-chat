//go:build integration

package api_test

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
)

func plain(width, height int, fill color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, fill)
		}
	}
	return img
}

// noise is an image no encoder makes small: what a photo is to the limits of an upload.
func noise(width, height int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	random := rand.New(rand.NewPCG(1, 2))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = byte(random.UintN(256)), byte(random.UintN(256)), byte(random.UintN(256)), 255
	}
	return img
}

func asPNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func asJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// setPicture uploads an image the way the web client does: as the body itself.
func (a *app) setPicture(t *testing.T, who *person, path string, picture []byte) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/octet-stream"
	return a.request(t, who.client, http.MethodPut, path, header, bytes.NewReader(picture))
}

// shown asks for a picture under the address the API named and returns what came with its size.
func (a *app) shown(t *testing.T, who *person, address string) (answer, image.Point) {
	t.Helper()
	got := a.call(t, who, http.MethodGet, address, nil)
	if got.status != http.StatusOK {
		return got, image.Point{}
	}
	if sniffed := http.DetectContentType(got.body); sniffed != got.header.Get("Content-Type") {
		t.Errorf("%s: the body is %s, the header says %s", address, sniffed, got.header.Get("Content-Type"))
	}
	if got.header.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("%s: a picture comes without nosniff", address)
	}
	picture, _, err := image.Decode(bytes.NewReader(got.body))
	if err != nil {
		t.Fatalf("%s: the body is no image: %v", address, err)
	}
	return got, picture.Bounds().Size()
}

// An account gives itself a picture, sees it, replaces and removes it. What the server keeps is its own
// square of it; the version of the profile, which the form of the profile saves against, stays.
func TestAnAccountSetsShowsAndRemovesItsAvatar(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	before := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK)
	if before.AvatarUrl != nil {
		t.Fatalf("a new account has the picture %s", *before.AvatarUrl)
	}
	if got := a.call(t, ada, http.MethodGet, "/api/v1/account/avatar", nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture of an account without one: status %d, body %q", got.status, got.body)
	}

	first := into[openapi.Account](t, a.setPicture(t, ada, "/api/v1/account/avatar", asJPEG(t, plain(600, 300, color.NRGBA{R: 200, A: 255}))), http.StatusOK)
	if first.AvatarUrl == nil || !strings.HasPrefix(*first.AvatarUrl, "/api/v1/account/avatar?v=") {
		t.Fatalf("avatarUrl after the upload = %v", first.AvatarUrl)
	}
	if first.Etag != before.Etag {
		t.Errorf("the etag of the profile moved from %s to %s with the picture", before.Etag, first.Etag)
	}
	got, size := a.shown(t, ada, *first.AvatarUrl)
	if got.status != http.StatusOK || size != image.Pt(256, 256) || got.header.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("the picture: status %d, %s, size %v, want a JPEG of 256 by 256", got.status, got.header.Get("Content-Type"), size)
	}
	if keep := got.header.Get("Cache-Control"); keep != "private, max-age=31536000, immutable" {
		t.Errorf("asked for by its version, the picture comes with Cache-Control %q", keep)
	}
	if got, _ := a.shown(t, ada, "/api/v1/account/avatar"); got.header.Get("Cache-Control") != "private, no-cache" {
		t.Errorf("asked for without a version, the picture comes with Cache-Control %q", got.header.Get("Cache-Control"))
	}
	if again := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK); *again.AvatarUrl != *first.AvatarUrl {
		t.Errorf("the profile names %s, the upload answered %s", *again.AvatarUrl, *first.AvatarUrl)
	}

	// A second picture has a new address; under the old one a browser asks again and gets the new one.
	second := into[openapi.Account](t, a.setPicture(t, ada, "/api/v1/account/avatar", asPNG(t, plain(40, 90, color.NRGBA{B: 200, A: 120}))), http.StatusOK)
	if *second.AvatarUrl == *first.AvatarUrl {
		t.Fatal("a new picture kept the address of the old one: browsers would keep showing the old")
	}
	got, size = a.shown(t, ada, *second.AvatarUrl)
	if size != image.Pt(40, 40) || got.header.Get("Content-Type") != "image/png" {
		t.Errorf("a small picture with transparent parts: %s, size %v, want a PNG of 40 by 40", got.header.Get("Content-Type"), size)
	}
	if got, size := a.shown(t, ada, *first.AvatarUrl); size != image.Pt(40, 40) || got.header.Get("Cache-Control") != "private, no-cache" {
		t.Errorf("under the address of the earlier picture: size %v, Cache-Control %q", size, got.header.Get("Cache-Control"))
	}
	if n := a.count(t, "select count(*) from account_avatars"); n != 1 {
		t.Errorf("%d pictures are stored for one account", n)
	}

	for range 2 {
		removed := into[openapi.Account](t, a.call(t, ada, http.MethodDelete, "/api/v1/account/avatar", nil), http.StatusOK)
		if removed.AvatarUrl != nil || removed.Etag != before.Etag {
			t.Errorf("after removing: avatarUrl %v, etag %s", removed.AvatarUrl, removed.Etag)
		}
	}
	if got := a.call(t, ada, http.MethodGet, *second.AvatarUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture after removing it: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from account_avatars"); n != 0 {
		t.Errorf("%d pictures are left after removing the only one", n)
	}
}

// The picture of an account shows wherever the person does in their spaces: in the list of members, next
// to what they say and react with. Whoever shares no space with them does not get it.
func TestTheMembersOfASpaceSeeTheAvatarOfEachOtherAndNobodyElseDoes(t *testing.T) {
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	globex := a.space(t, eve, "globex")
	if member.AvatarUrl != nil {
		t.Fatalf("a member without a picture has avatarUrl %s", *member.AvatarUrl)
	}
	into[openapi.Account](t, a.setPicture(t, mia, "/api/v1/account/avatar", asPNG(t, plain(300, 300, color.NRGBA{G: 180, A: 255}))), http.StatusOK)

	seen := into[openapi.Member](t, a.call(t, ada, http.MethodGet, memberPath(acme, member.Id), nil), http.StatusOK)
	want := memberPath(acme, member.Id) + "/avatar" + "?v="
	if seen.AvatarUrl == nil || !strings.HasPrefix(*seen.AvatarUrl, want) {
		t.Fatalf("avatarUrl of the member = %v, want it to start with %s", seen.AvatarUrl, want)
	}
	if got, size := a.shown(t, ada, *seen.AvatarUrl); got.status != http.StatusOK || size != image.Pt(256, 256) {
		t.Fatalf("the picture of another member: status %d, size %v", got.status, size)
	}
	list := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	for _, item := range list.Items {
		if has := item.AvatarUrl != nil; has != (item.Id == member.Id) {
			t.Errorf("in the list of members %s has a picture: %v", item.Name, has)
		}
	}
	channel := a.mainChannel(t, ada, acme)
	said := a.say(t, mia, acme, channel.Id, "hello")
	if said.Author.AvatarUrl == nil || *said.Author.AvatarUrl != *seen.AvatarUrl {
		t.Errorf("next to the message the author has avatarUrl %v, want %s", said.Author.AvatarUrl, *seen.AvatarUrl)
	}
	for _, message := range a.history(t, ada, acme, channel.Id, "") {
		if message.Id == said.Id && (message.Author.AvatarUrl == nil || *message.Author.AvatarUrl != *seen.AvatarUrl) {
			t.Errorf("in the history the author has avatarUrl %v", message.Author.AvatarUrl)
		}
	}

	// Somebody from another space asks for the same picture: in the space of the member, and with the id
	// of the member in their own.
	for name, address := range map[string]string{
		"in the space of the member": *seen.AvatarUrl,
		"in a space of their own":    memberPath(globex, member.Id) + "/avatar",
	} {
		if got := a.call(t, eve, http.MethodGet, address, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("an outsider asking %s: status %d, body %q", name, got.status, got.body)
		}
	}

	// A member that has left still shows their picture next to what they said, until they take it away.
	if got := a.call(t, mia, http.MethodDelete, memberPath(acme, member.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got, _ := a.shown(t, ada, *seen.AvatarUrl); got.status != http.StatusOK {
		t.Errorf("the picture of a member that has left: status %d", got.status)
	}
	into[openapi.Account](t, a.call(t, mia, http.MethodDelete, "/api/v1/account/avatar", nil), http.StatusOK)
	if got := a.call(t, ada, http.MethodGet, *seen.AvatarUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the picture after its account removed it: status %d", got.status)
	}
	if gone := into[openapi.Member](t, a.call(t, ada, http.MethodGet, memberPath(acme, member.Id), nil), http.StatusOK); gone.AvatarUrl != nil {
		t.Errorf("the member still names the picture %s", *gone.AvatarUrl)
	}
}

// The icon of a space is for those who may change the space to set, and for all its members to see. The
// emoji stays next to it, and the version the settings are saved against does not move.
func TestWhoMayChangeASpaceGivesItAPictureAsIcon(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	live := a.startRealtime(t)
	miaTab := live.open(t, mia)
	picture := asPNG(t, plain(128, 128, color.NRGBA{R: 240, G: 160, A: 255}))

	if got := a.setPicture(t, mia, spacePath(acme, "/icon"), picture); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Fatalf("a member sets the icon: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, mia, http.MethodGet, spacePath(acme, "/icon"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the icon of a space without one: status %d", got.status)
	}
	current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	changed := into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), picture), http.StatusOK)
	if changed.IconUrl == nil || !strings.HasPrefix(*changed.IconUrl, spacePath(acme, "/icon")+"?v=") {
		t.Fatalf("iconUrl after the upload = %v", changed.IconUrl)
	}
	if changed.Etag != current.Etag || changed.Icon != current.Icon {
		t.Errorf("etag %s and emoji %q became %s and %q with the picture", current.Etag, current.Icon, changed.Etag, changed.Icon)
	}
	if got := miaTab.hears(t, "space.changed")[0]; got.SpaceID != acme.Id {
		t.Errorf("the member heard of a change to space %s", got.SpaceID)
	}
	if got, size := a.shown(t, mia, *changed.IconUrl); got.status != http.StatusOK || size != image.Pt(128, 128) {
		t.Errorf("the icon as a member sees it: status %d, size %v", got.status, size)
	}
	spaces := into[openapi.SpaceList](t, a.call(t, mia, http.MethodGet, "/api/v1/spaces", nil), http.StatusOK)
	if len(spaces.Items) != 1 || spaces.Items[0].IconUrl == nil || *spaces.Items[0].IconUrl != *changed.IconUrl {
		t.Errorf("the list of spaces names the icon %v", spaces.Items)
	}
	// Saving the settings with the version read before the upload still works.
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"name": "Acme Inc."}, ifMatch(current.Etag)); got.status != http.StatusOK {
		t.Errorf("save the settings after the upload: status %d, body %q", got.status, got.body)
	}
	miaTab.hears(t, "space.changed")

	if got := a.call(t, mia, http.MethodDelete, spacePath(acme, "/icon"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("a member removes the icon: status %d", got.status)
	}
	for round := range 2 {
		removed := into[openapi.Space](t, a.call(t, ada, http.MethodDelete, spacePath(acme, "/icon"), nil), http.StatusOK)
		if removed.IconUrl != nil {
			t.Errorf("after removing, the space names the icon %s", *removed.IconUrl)
		}
		if round == 0 {
			miaTab.hears(t, "space.changed")
		}
	}
	// Removing what is not there changed nothing and told nobody.
	live.quiet(t, miaTab)
	if got := a.call(t, mia, http.MethodGet, *changed.IconUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the icon after removing it: status %d", got.status)
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'space.updated' and data->'changed' ? 'iconImage'"); n != 2 {
		t.Errorf("%d entries of the audit log name the icon, want one for setting and one for removing", n)
	}
}

// A deleted space shows its icon to its owners, who still see the space and may restore it, and to nobody
// else: for admins and members the space is gone.
func TestTheIconOfADeletedSpaceIsForItsOwnersOnly(t *testing.T) {
	a := newApp(t)
	ada, bob, cy, mia := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "owner")
	a.join(t, ada, acme, cy, "admin")
	a.join(t, ada, acme, mia, "member")
	changed := into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), asPNG(t, plain(64, 64, color.NRGBA{B: 200, A: 255}))), http.StatusOK)
	if changed.IconUrl == nil {
		t.Fatal("the space names no icon after the upload")
	}
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}

	for _, owner := range []*person{ada, bob} {
		if got, size := a.shown(t, owner, *changed.IconUrl); got.status != http.StatusOK || size != image.Pt(64, 64) {
			t.Errorf("the icon of the deleted space for the owner %s: status %d, size %v", owner.name, got.status, size)
		}
	}
	if deleted := into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK); deleted.IconUrl == nil || *deleted.IconUrl != *changed.IconUrl {
		t.Errorf("the deleted space names the icon %v to an owner, want %s", deleted.IconUrl, *changed.IconUrl)
	}
	for _, other := range []*person{cy, mia} {
		if got := a.call(t, other, http.MethodGet, *changed.IconUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("the icon of the deleted space for %s: status %d, body %q", other.name, got.status, got.body)
		}
	}
}

// What is no PNG or JPEG, too large or with too long a side is refused with the field `image`, and
// nothing is stored. A picture larger than any JSON body the API takes goes through.
func TestAPictureThatIsNoneOrTooLargeIsRefused(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	large := asPNG(t, noise(300, 300))
	if len(large) <= 64<<10 || len(large) > pictures.MaxBytes {
		t.Fatalf("the large picture of this test has %d bytes: it must lie between the limit of other bodies and that of pictures", len(large))
	}
	tooLarge := append(asPNG(t, plain(10, 10, color.NRGBA{A: 255})), bytes.Repeat([]byte{0}, pictures.MaxBytes)...)
	cases := []struct {
		name  string
		body  []byte
		field string
	}{
		{"text", []byte("no image at all"), "image: invalid"},
		{"an SVG", []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`), "image: invalid"},
		{"a GIF", []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"), "image: invalid"},
		{"a PNG with too long a side", asPNG(t, plain(pictures.MaxSourceSide+1, 8, color.NRGBA{A: 255})), "image: invalid"},
		{"a body over the limit", tooLarge, "image: too_long"},
		{"an empty body", []byte{}, "image: required"},
	}
	for _, path := range []string{"/api/v1/account/avatar", spacePath(acme, "/icon")} {
		for _, c := range cases {
			got := a.setPicture(t, ada, path, c.body)
			if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{c.field}) {
				t.Errorf("%s to %s: status %d, body %q, want invalid_request with %s", c.name, path, got.status, got.body, c.field)
			}
		}
		if got := a.setPicture(t, ada, path, large); got.status != http.StatusOK {
			t.Errorf("a picture of %d bytes to %s: status %d, body %q", len(large), path, got.status, got.body)
		}
	}
	if avatars, icons := a.count(t, "select count(*) from account_avatars"), a.count(t, "select count(*) from space_icons"); avatars != 1 || icons != 1 {
		t.Errorf("%d avatars and %d icons are stored, want only the one that was taken each", avatars, icons)
	}
	// Without the marks of a writing request nothing is taken, as everywhere.
	header := map[string]string{"Content-Type": "application/octet-stream"}
	if got := a.request(t, ada.client, http.MethodPut, "/api/v1/account/avatar", header, bytes.NewReader(large)); !got.failed(t, http.StatusForbidden, "origin_rejected") {
		t.Errorf("an upload without the CSRF header: status %d, body %q", got.status, got.body)
	}
}
