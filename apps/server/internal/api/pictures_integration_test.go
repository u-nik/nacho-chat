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

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging/imagingtest"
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
	t.Parallel()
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
	t.Parallel()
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

// A member gives themselves a picture of their own in one space: there it takes the place of the avatar of
// their account wherever the space shows them, in their other spaces the avatar of the account stays. Only
// the member sets it, others see the square the server wrote, and removing it brings the avatar back.
func TestAMemberShowsAPictureOfTheirOwnInOneSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	miaInAcme := a.join(t, ada, acme, mia, "member")
	miaInGlobex := a.join(t, eve, globex, mia, "member")
	account := into[openapi.Account](t, a.setPicture(t, mia, "/api/v1/account/avatar", asPNG(t, plain(64, 64, color.NRGBA{G: 180, A: 255}))), http.StatusOK)
	if account.AvatarUrl == nil {
		t.Fatal("the account carries no avatarUrl after setting its avatar")
	}
	accountVersion := strings.TrimPrefix(*account.AvatarUrl, "/api/v1/account/avatar")
	live := a.startRealtime(t)
	adaTab, eveTab := live.open(t, ada), live.open(t, eve)
	own := memberPath(acme, miaInAcme.Id) + "/avatar"
	picture := asJPEG(t, plain(600, 300, color.NRGBA{R: 200, A: 255}))

	// Nobody sets or removes it for somebody else, not even an owner; for an outsider the space does not
	// exist, and in their own space the member is nobody.
	for _, refused := range []struct {
		who    *person
		path   string
		status int
		code   string
	}{
		{ada, own, http.StatusForbidden, "forbidden"},
		{eve, own, http.StatusNotFound, "not_found"},
		{eve, memberPath(globex, miaInAcme.Id) + "/avatar", http.StatusNotFound, "not_found"},
	} {
		if got := a.setPicture(t, refused.who, refused.path, picture); !got.failed(t, refused.status, refused.code) {
			t.Errorf("%s sets %s: status %d, body %q", refused.who.name, refused.path, got.status, got.body)
		}
		if got := a.call(t, refused.who, http.MethodDelete, refused.path, nil); !got.failed(t, refused.status, refused.code) {
			t.Errorf("%s removes %s: status %d, body %q", refused.who.name, refused.path, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from member_avatars"); n != 0 {
		t.Fatalf("refused uploads left %d pictures", n)
	}

	set := into[openapi.Member](t, a.setPicture(t, mia, own, picture), http.StatusOK)
	if !set.SpaceAvatar || set.AvatarUrl == nil || !strings.HasPrefix(*set.AvatarUrl, own+"?v=") || strings.HasSuffix(*set.AvatarUrl, accountVersion) {
		t.Fatalf("after the upload: spaceAvatar %v, avatarUrl %v; want a picture of its own under %s", set.SpaceAvatar, set.AvatarUrl, own)
	}
	if got := adaTab.hears(t, "member.updated")[0]; got.SpaceID != acme.Id || got.MemberID != miaInAcme.Id {
		t.Errorf("ada heard of member %s in space %s", got.MemberID, got.SpaceID)
	}
	live.quiet(t, adaTab, eveTab)

	// What the others get is the square the server wrote, never the bytes sent.
	got, size := a.shown(t, ada, *set.AvatarUrl)
	if got.status != http.StatusOK || size != image.Pt(256, 256) || got.header.Get("Content-Type") != "image/jpeg" || bytes.Equal(got.body, picture) {
		t.Fatalf("the picture in the space: status %d, %s, size %v, the bytes sent: %v", got.status, got.header.Get("Content-Type"), size, bytes.Equal(got.body, picture))
	}
	if keep := got.header.Get("Cache-Control"); keep != "private, max-age=31536000, immutable" {
		t.Errorf("asked for by its version, the picture comes with Cache-Control %q", keep)
	}
	stored := a.count(t, "select count(*) from member_avatars where space_id = $1 and member_id = $2 and data = $3", acme.Id, miaInAcme.Id, got.body)
	if stored != 1 {
		t.Errorf("%d stored pictures match the one served", stored)
	}

	// Wherever acme shows the member: the member itself, the list, next to what she says.
	if seen := a.member(t, ada, acme, miaInAcme.Id); !seen.SpaceAvatar || seen.AvatarUrl == nil || *seen.AvatarUrl != *set.AvatarUrl {
		t.Errorf("the member as ada sees her: spaceAvatar %v, avatarUrl %v", seen.SpaceAvatar, seen.AvatarUrl)
	}
	for _, member := range a.members(t, ada, acme) {
		if member.Id == miaInAcme.Id && (member.AvatarUrl == nil || *member.AvatarUrl != *set.AvatarUrl) {
			t.Errorf("in the list of members she has avatarUrl %v", member.AvatarUrl)
		}
	}
	channel := a.mainChannel(t, ada, acme)
	said := a.say(t, mia, acme, channel.Id, "hello")
	if said.Author.AvatarUrl == nil || *said.Author.AvatarUrl != *set.AvatarUrl {
		t.Errorf("next to the message the author has avatarUrl %v", said.Author.AvatarUrl)
	}
	if heard := adaTab.hears(t, "message.created")[0]; heard.Message == nil || heard.Message.Author.AvatarUrl == nil || *heard.Message.Author.AvatarUrl != *set.AvatarUrl {
		t.Errorf("the message ada hears names the picture %v", heard.Message)
	}

	// In globex the avatar of the account stays, for the member and for the others.
	there := a.member(t, eve, globex, miaInGlobex.Id)
	if there.SpaceAvatar || there.AvatarUrl == nil || !strings.HasSuffix(*there.AvatarUrl, accountVersion) {
		t.Fatalf("in the other space: spaceAvatar %v, avatarUrl %v; want the avatar of the account", there.SpaceAvatar, there.AvatarUrl)
	}
	if got, size := a.shown(t, eve, *there.AvatarUrl); got.status != http.StatusOK || size != image.Pt(64, 64) {
		t.Errorf("the picture in the other space: status %d, size %v; want the avatar of the account", got.status, size)
	}

	// Removing it brings the avatar of the account back; once more changes nothing and tells nobody.
	removed := into[openapi.Member](t, a.call(t, mia, http.MethodDelete, own, nil), http.StatusOK)
	if removed.SpaceAvatar || removed.AvatarUrl == nil || *removed.AvatarUrl != own+accountVersion {
		t.Errorf("after removing: spaceAvatar %v, avatarUrl %v; want %s", removed.SpaceAvatar, removed.AvatarUrl, own+accountVersion)
	}
	adaTab.hears(t, "member.updated")
	if again := into[openapi.Member](t, a.call(t, mia, http.MethodDelete, own, nil), http.StatusOK); again.SpaceAvatar || again.AvatarUrl == nil || *again.AvatarUrl != own+accountVersion {
		t.Errorf("removing again: spaceAvatar %v, avatarUrl %v; want %s", again.SpaceAvatar, again.AvatarUrl, own+accountVersion)
	}
	live.quiet(t, adaTab, eveTab)
	if n := a.count(t, "select count(*) from member_avatars"); n != 0 {
		t.Errorf("%d pictures are left after removing the only one", n)
	}
	// Under the address of the removed picture a browser asks again and gets the avatar of the account.
	if got, size := a.shown(t, ada, *set.AvatarUrl); size != image.Pt(64, 64) || got.header.Get("Cache-Control") != "private, no-cache" {
		t.Errorf("under the address of the removed picture: size %v, Cache-Control %q", size, got.header.Get("Cache-Control"))
	}

	// Being deactivated keeps it.
	set = into[openapi.Member](t, a.setPicture(t, mia, own, picture), http.StatusOK)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, miaInAcme.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.setPicture(t, mia, own, picture); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a deactivated member sets the picture: status %d, body %q", got.status, got.body)
	}
	if kept := a.member(t, ada, acme, miaInAcme.Id); !kept.SpaceAvatar || kept.AvatarUrl == nil || *kept.AvatarUrl != *set.AvatarUrl {
		t.Errorf("deactivated: spaceAvatar %v, avatarUrl %v; want the picture kept", kept.SpaceAvatar, kept.AvatarUrl)
	}
}

// The picture in a space goes with the membership: whoever leaves or is removed shows the avatar of their
// account there again, next to what they said, and whoever shows them hears of it.
func TestLeavingOrBeingRemovedTakesThePictureInTheSpaceAlong(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, bob := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	members := map[*person]openapi.Member{mia: a.join(t, ada, acme, mia, "member"), bob: a.join(t, ada, acme, bob, "member")}
	channel := a.mainChannel(t, ada, acme)
	for who, member := range members {
		into[openapi.Member](t, a.setPicture(t, who, memberPath(acme, member.Id)+"/avatar", asPNG(t, plain(32, 32, color.NRGBA{B: 200, A: 255}))), http.StatusOK)
		a.say(t, who, acme, channel.Id, "bye from "+who.name)
	}
	live := a.startRealtime(t)
	adaTab := live.open(t, ada)

	for who, leaving := range map[*person]*person{mia: mia, bob: ada} {
		member := members[who]
		if got := a.call(t, leaving, http.MethodDelete, memberPath(acme, member.Id), nil); got.status != http.StatusNoContent {
			t.Fatalf("%s takes %s out: status %d, body %q", leaving.name, who.name, got.status, got.body)
		}
		var heard event
		for heard.Type != "member.updated" {
			heard = adaTab.next(t)
		}
		if heard.SpaceID != acme.Id || heard.MemberID != member.Id {
			t.Errorf("ada heard of member %s in space %s, want %s", heard.MemberID, heard.SpaceID, who.name)
		}
		gone := a.member(t, ada, acme, member.Id)
		if gone.SpaceAvatar || gone.AvatarUrl != nil {
			t.Errorf("%s after leaving: spaceAvatar %v, avatarUrl %v; want no picture, the account has none", who.name, gone.SpaceAvatar, gone.AvatarUrl)
		}
		if n := a.count(t, "select count(*) from member_avatars where member_id = $1", member.Id); n != 0 {
			t.Errorf("%d pictures of %s are left in the space", n, who.name)
		}
	}
	for _, message := range a.history(t, ada, acme, channel.Id, "") {
		if message.Author.AvatarUrl != nil {
			t.Errorf("next to %q the author still has the picture %s", message.Body, *message.Author.AvatarUrl)
		}
	}
	if n := a.count(t, "select count(*) from memberships where avatar_id is not null"); n != 0 {
		t.Errorf("%d memberships still name a picture", n)
	}
}

// The icon of a space is for those who may change the space to set, and for all its members to see. The
// emoji stays next to it, and the version the settings are saved against does not move.
func TestWhoMayChangeASpaceGivesItAPictureAsIcon(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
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
		{"a JPEG with too many scans", imagingtest.Progressive(256, 256, 101), "image: invalid"},
		{"a body over the limit", tooLarge, "image: too_long"},
		{"an empty body", []byte{}, "image: required"},
	}
	for _, path := range []string{"/api/v1/account/avatar", spacePath(acme, "/icon"), memberPath(acme, acme.Membership.MemberId) + "/avatar"} {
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
	avatars, icons, own := a.count(t, "select count(*) from account_avatars"), a.count(t, "select count(*) from space_icons"), a.count(t, "select count(*) from member_avatars")
	if avatars != 1 || icons != 1 || own != 1 {
		t.Errorf("%d avatars, %d icons and %d pictures in a space are stored, want only the one that was taken each", avatars, icons, own)
	}
	// Without the marks of a writing request nothing is taken, as everywhere.
	header := map[string]string{"Content-Type": "application/octet-stream"}
	if got := a.request(t, ada.client, http.MethodPut, "/api/v1/account/avatar", header, bytes.NewReader(large)); !got.failed(t, http.StatusForbidden, "origin_rejected") {
		t.Errorf("an upload without the CSRF header: status %d, body %q", got.status, got.body)
	}
}

// Whoever may not store a picture somewhere hears so before the server looks at what they sent: also with data that
// is no image, which whoever may store one is told.
func TestWhoMayNotStoreAPictureIsRefusedBeforeItIsRead(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia, gil, eve := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "gil"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, mia, "member")
	lobby := a.channel(t, ada, acme, "lobby", nil)
	a.guest(t, ada, acme, gil, lobby.Id)
	bot := a.bot(t, ada, acme, "Deploy")
	a.spaceSettings(t, ada, acme, object{"membersMayAddEmoji": false})

	icon, botPicture := spacePath(acme, "/icon"), botPath(acme, bot.Id, "/picture")
	adas, mias := memberPath(acme, acme.Membership.MemberId)+"/avatar", memberPath(acme, member.Id)+"/avatar"
	const emoji = "the emoji"
	const forbidden, notFound = http.StatusForbidden, http.StatusNotFound
	codes := map[int]string{forbidden: "forbidden", notFound: "not_found"}
	for _, c := range []struct {
		name   string
		who    *person
		path   string
		status int
	}{
		{"a member", mia, icon, forbidden},
		{"a guest", gil, icon, forbidden},
		{"somebody else", eve, icon, notFound},
		{"a member against the setting", mia, emoji, forbidden},
		{"a guest", gil, emoji, forbidden},
		{"somebody else", eve, emoji, notFound},
		{"a member", mia, botPicture, forbidden},
		{"a guest", gil, botPicture, forbidden},
		{"somebody else", eve, botPicture, notFound},
		{"the owner, of a bot that is none", ada, botPath(acme, uuid.New(), "/picture"), notFound},
		{"another member", mia, adas, forbidden},
		{"the owner", ada, mias, forbidden},
		{"the owner, of a member who is none", ada, memberPath(acme, uuid.New()) + "/avatar", notFound},
		{"a guest who does not see the member", gil, mias, notFound},
		{"somebody else", eve, mias, notFound},
	} {
		var got answer
		if c.path == emoji {
			got = a.addEmoji(t, c.who, acme, "pic", []byte("no image at all"))
		} else {
			got = a.setPicture(t, c.who, c.path, []byte("no image at all"))
		}
		if !got.failed(t, c.status, codes[c.status]) {
			t.Errorf("%s stores no image at %s: status %d, body %q, want %d", c.name, c.path, got.status, got.body, c.status)
		}
	}
	// Whoever may is told what is wrong with it.
	for _, path := range []string{icon, botPicture, adas} {
		if got := a.setPicture(t, ada, path, []byte("no image at all")); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("the owner stores no image at %s: status %d, body %q", path, got.status, got.body)
		}
	}
}

// The right is checked before the picture is made, and once more where it is stored: whoever loses it in between
// stores nothing.
func TestTheRightToStoreAPictureIsCheckedAgainWhereItIsStored(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, cy := a.person(t, "ada"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, cy, "admin")
	bot := a.bot(t, ada, acme, "Deploy")
	a.spaceSettings(t, ada, acme, object{"membersMayAddEmoji": false})
	picture := string(asPNG(t, plain(16, 16, color.NRGBA{B: 200, A: 255})))
	holder := a.database.Owner(t)

	for _, c := range []struct{ name, method, path, stored string }{
		{"the icon", http.MethodPut, spacePath(acme, "/icon"), "select count(*) from space_icons"},
		{"an emoji", http.MethodPost, spacePath(acme, "/emoji?name=pic"), "select count(*) from custom_emoji"},
		{"the picture of a bot", http.MethodPut, botPath(acme, bot.Id, "/picture"), "select count(*) from member_avatars"},
	} {
		a.sql(t, "update memberships set role = 'admin' where id = $1", member.Id)
		hold, err := holder.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := hold.Exec(t.Context(), "select 1 from spaces where id = $1 for update", acme.Id); err != nil {
			t.Fatal(err)
		}
		header := a.writing()
		header["Content-Type"] = "application/octet-stream"
		answer := a.requestAsync(cy.client, c.method, c.path, header, picture)
		// The picture is made and waits for the space: the first check has let it through.
		a.blockedBy(t, holder)
		if _, err := hold.Exec(t.Context(), "update memberships set role = 'member' where id = $1", member.Id); err != nil {
			t.Fatal(err)
		}
		if err := hold.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := answered(t, c.name, answer); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s, by an admin who is one no longer: status %d, body %q", c.name, got.status, got.body)
		}
		if n := a.count(t, c.stored); n != 0 {
			t.Errorf("%s is stored %d times", c.name, n)
		}
	}
}

// version is the picture an address of the API names.
func version(t *testing.T, address string) string {
	t.Helper()
	_, picture, found := strings.Cut(address, "?v=")
	if !found || picture == "" {
		t.Fatalf("the address %s names no picture", address)
	}
	return picture
}

// Whoever follows the link of an invitation sees the picture of the space as long as the invitation is open
// to them, and nowhere else: not through a link that no longer counts, and not under the address the space
// gives its members.
func TestTheLinkOfAnInvitationShowsThePictureOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	preview := func(who *person, token string) answer {
		t.Helper()
		return a.call(t, who, http.MethodGet, "/api/v1/invitations/"+token, nil)
	}
	icon := func(token string) string {
		return "/api/v1/invitations/" + token + "/icon"
	}
	hidden := func(what string, who *person, token string) {
		t.Helper()
		if got := a.call(t, who, http.MethodGet, icon(token), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: the picture: status %d, body %q, want 404 not_found", what, got.status, got.body)
		}
	}

	// A space without a picture names none, and there is none to get.
	_, token := a.link(t, ada, acme, nil)
	if got := into[openapi.InvitationPreview](t, preview(bob, token), http.StatusOK); got.Space.IconUrl != nil {
		t.Fatalf("the preview of a space without a picture names %s", *got.Space.IconUrl)
	}
	hidden("a space without a picture", bob, token)

	ofAcme := into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), asPNG(t, plain(96, 96, color.NRGBA{R: 240, G: 160, A: 255}))), http.StatusOK)
	ofGlobex := into[openapi.Space](t, a.setPicture(t, eve, spacePath(globex, "/icon"), asPNG(t, plain(48, 48, color.NRGBA{B: 200, A: 255}))), http.StatusOK)
	if ofAcme.IconUrl == nil || ofGlobex.IconUrl == nil {
		t.Fatal("a space names no icon after the upload")
	}

	// Behind a link, to everybody who is signed in: the picture of the space, answered like that of a member.
	shownTo := into[openapi.InvitationPreview](t, preview(bob, token), http.StatusOK).Space
	if shownTo.IconUrl == nil || *shownTo.IconUrl != icon(token)+"?v="+version(t, *ofAcme.IconUrl) {
		t.Fatalf("iconUrl of the preview = %v, want %s with the picture the space names", shownTo.IconUrl, icon(token))
	}
	asMember, _ := a.shown(t, ada, *ofAcme.IconUrl)
	got, size := a.shown(t, bob, *shownTo.IconUrl)
	if got.status != http.StatusOK || size != image.Pt(96, 96) {
		t.Fatalf("the picture behind a link: status %d, size %v, want the picture of 96 by 96", got.status, size)
	}
	if !bytes.Equal(got.body, asMember.body) || got.header.Get("Content-Type") != asMember.header.Get("Content-Type") {
		t.Errorf("behind a link comes %d bytes of %s, a member gets %d bytes of %s", len(got.body), got.header.Get("Content-Type"),
			len(asMember.body), asMember.header.Get("Content-Type"))
	}
	if keep := got.header.Get("Cache-Control"); keep != "private, max-age=31536000, immutable" {
		t.Errorf("asked for by its version, the picture comes with Cache-Control %q", keep)
	}
	for name, address := range map[string]string{"without a version": icon(token), "with another version": icon(token) + "?v=" + version(t, *ofGlobex.IconUrl)} {
		if got, size := a.shown(t, bob, address); size != image.Pt(96, 96) || got.header.Get("Cache-Control") != "private, no-cache" {
			t.Errorf("asked for %s: size %v, Cache-Control %q", name, size, got.header.Get("Cache-Control"))
		}
	}
	if got := a.call(t, bob, http.MethodGet, icon(token)+"?v=nonsense", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a version that is none: status %d, body %q", got.status, got.body)
	}
	// The address the space gives its members stays closed to somebody who is only invited.
	if got := a.call(t, bob, http.MethodGet, *ofAcme.IconUrl, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("the icon of the space itself for somebody who is invited: status %d, body %q", got.status, got.body)
	}
	// A token opens its own space and no other: that of another space leads to the picture of that one.
	_, other := a.link(t, eve, globex, nil)
	if _, size := a.shown(t, bob, icon(other)); size != image.Pt(48, 48) {
		t.Errorf("the link of another space shows a picture of %v, want that of its own space", size)
	}

	// By e-mail, only to the account with the invited address.
	invitation := a.invite(t, ada, acme, bob.email)
	mailed := a.tokenIn(t, a.mails(t, bob.email, 1)[0])
	byMail := into[openapi.InvitationPreview](t, preview(bob, mailed), http.StatusOK).Space
	if byMail.IconUrl == nil || !strings.HasPrefix(*byMail.IconUrl, icon(mailed)+"?v=") {
		t.Fatalf("iconUrl of the preview of an invitation by e-mail = %v", byMail.IconUrl)
	}
	if got, size := a.shown(t, bob, *byMail.IconUrl); got.status != http.StatusOK || size != image.Pt(96, 96) {
		t.Errorf("the picture for the invited address: status %d, size %v", got.status, size)
	}
	if got := preview(cy, mailed); !got.failed(t, http.StatusForbidden, "invitation_not_for_you") {
		t.Fatalf("the preview for another address: status %d, body %q", got.status, got.body)
	}
	hidden("an invitation to another address", cy, mailed)

	// Revoked, the invitation shows nothing any more.
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", invitation.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	if got := preview(bob, mailed); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Fatalf("the preview after revoking: status %d, body %q", got.status, got.body)
	}
	hidden("a revoked invitation", bob, mailed)

	// Nor does a link that is used up, to nobody: whoever it led into the space is a member now, and the
	// preview, which still leads them there, names the address of the space.
	_, once := a.link(t, ada, acme, object{"maxUses": 1})
	if got := a.call(t, cy, http.MethodPut, acceptance(once), nil); got.status != http.StatusCreated {
		t.Fatalf("use the link: status %d, body %q", got.status, got.body)
	}
	hidden("a link that is used up", bob, once)
	hidden("a link that is used up, as the member it made", cy, once)
	inside := into[openapi.InvitationPreview](t, preview(cy, once), http.StatusOK)
	if !inside.AlreadyMember || inside.Space.IconUrl == nil || *inside.Space.IconUrl != *ofAcme.IconUrl {
		t.Fatalf("the preview of a used-up link for the member it made = %+v with iconUrl %v, want the address of the space %s",
			inside, inside.Space.IconUrl, *ofAcme.IconUrl)
	}
	if got, size := a.shown(t, cy, *inside.Space.IconUrl); got.status != http.StatusOK || size != image.Pt(96, 96) {
		t.Errorf("the picture the preview names to a member: status %d, size %v", got.status, size)
	}
	// A member behind a link that still counts is somebody signed in like everybody else.
	if owner := into[openapi.InvitationPreview](t, preview(ada, token), http.StatusOK); !owner.AlreadyMember || owner.Space.IconUrl == nil || *owner.Space.IconUrl != *ofAcme.IconUrl {
		t.Errorf("the preview of an open link for the owner = %+v with iconUrl %v", owner, owner.Space.IconUrl)
	}
	if got, _ := a.shown(t, ada, icon(token)); got.status != http.StatusOK {
		t.Errorf("the picture behind an open link for a member: status %d", got.status)
	}

	// Run out, switched off for the space, or a token nobody handed out.
	runOut, late := a.link(t, ada, acme, nil)
	a.sql(t, "update invitations set expires_at = now() - interval '1 second' where id = $1", runOut.Id)
	hidden("a link that has run out", bob, late)
	for _, enabled := range []bool{false, true} {
		current := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK)
		switched := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"invitationLinksEnabled": enabled}}, ifMatch(current.Etag))
		if switched.status != http.StatusOK {
			t.Fatalf("switch links to %v: status %d, body %q", enabled, switched.status, switched.body)
		}
		if !enabled {
			hidden("links switched off", bob, token)
		}
	}
	if got, _ := a.shown(t, bob, icon(token)); got.status != http.StatusOK {
		t.Errorf("the picture behind a link after links are back on: status %d", got.status)
	}
	for name, bad := range map[string]string{"short": "abc", "unknown": strings.Repeat("A", 43), "not base64": strings.Repeat("!", 43)} {
		hidden("a "+name+" token", bob, bad)
	}

	// A deleted space shows nothing through its invitations, to its members neither.
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	hidden("a deleted space", bob, token)
	hidden("a deleted space, as a member", cy, token)
	hidden("a deleted space, as the owner", ada, token)
}

// An invitation to the address of an account is offered to it with the picture of the space, without the
// link at hand. The picture goes to that account alone, and only as long as the invitation is offered.
func TestAnInvitationOfferedToAnAccountShowsThePictureOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex, initech := a.space(t, ada, "acme"), a.space(t, eve, "globex"), a.space(t, eve, "initech")
	offered := func(who *person) map[uuid.UUID]openapi.InvitedSpace {
		t.Helper()
		list := into[openapi.AccountInvitationList](t, a.call(t, who, http.MethodGet, "/api/v1/account/invitations", nil), http.StatusOK)
		spaces := map[uuid.UUID]openapi.InvitedSpace{}
		for _, item := range list.Items {
			spaces[item.Id] = item.Space
		}
		return spaces
	}
	icon := func(invitation uuid.UUID) string {
		return "/api/v1/account/invitations/" + invitation.String() + "/icon"
	}
	hidden := func(what string, who *person, address string) {
		t.Helper()
		if got := a.call(t, who, http.MethodGet, address, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: the picture: status %d, body %q, want 404 not_found", what, got.status, got.body)
		}
	}
	ofAcme := into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), asPNG(t, plain(96, 96, color.NRGBA{R: 240, G: 160, A: 255}))), http.StatusOK)
	into[openapi.Space](t, a.setPicture(t, eve, spacePath(globex, "/icon"), asPNG(t, plain(48, 48, color.NRGBA{B: 200, A: 255}))), http.StatusOK)

	toAcme := a.invite(t, ada, acme, "BOB@example.com")
	toGlobex := a.invite(t, eve, globex, bob.email)
	toInitech := a.invite(t, eve, initech, bob.email)
	spaces := offered(bob)
	if len(spaces) != 3 {
		t.Fatalf("bob is offered %d invitations, want 3", len(spaces))
	}
	// A space without a picture names none, and there is none to get.
	if spaces[toInitech.Id].IconUrl != nil {
		t.Errorf("an invitation into a space without a picture names %s", *spaces[toInitech.Id].IconUrl)
	}
	hidden("a space without a picture", bob, icon(toInitech.Id))

	want := icon(toAcme.Id) + "?v=" + version(t, *ofAcme.IconUrl)
	if got := spaces[toAcme.Id].IconUrl; got == nil || *got != want {
		t.Fatalf("iconUrl of the invitation offered = %v, want %s", got, want)
	}
	got, size := a.shown(t, bob, want)
	if got.status != http.StatusOK || size != image.Pt(96, 96) || got.header.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Fatalf("the picture of an invitation offered: status %d, size %v, Cache-Control %q", got.status, size, got.header.Get("Cache-Control"))
	}
	if got, _ := a.shown(t, bob, icon(toAcme.Id)); got.header.Get("Cache-Control") != "private, no-cache" {
		t.Errorf("asked for without a version, the picture comes with Cache-Control %q", got.header.Get("Cache-Control"))
	}
	if globexIcon := spaces[toGlobex.Id].IconUrl; globexIcon == nil {
		t.Error("the invitation into the second space with a picture names none")
	} else if _, size := a.shown(t, bob, *globexIcon); size != image.Pt(48, 48) {
		t.Errorf("the invitation into another space shows a picture of %v, want that of its own space", size)
	}

	// Nobody else gets it by the id of the invitation: not the one who invited, who is a member and has the
	// address of the space for it, and not somebody from another space.
	hidden("asked for by the one who invited", ada, want)
	hidden("asked for by somebody from another space", eve, want)
	hidden("an invitation that does not exist", bob, icon(uuid.New()))
	if got := a.call(t, bob, http.MethodGet, "/api/v1/account/invitations/nonsense/icon", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("an id that is none: status %d, body %q", got.status, got.body)
	}
	// The address the space gives its members stays closed to somebody who is only invited.
	hidden("the icon of the space itself for somebody who is invited", bob, *ofAcme.IconUrl)
	// An invitation link is for whoever has it, not for an address: its id opens nothing here.
	link, _ := a.link(t, ada, acme, nil)
	hidden("the id of an invitation link", bob, icon(link.Id))

	// Revoked or run out, an invitation is not offered any more, and its picture goes with it.
	if got := a.call(t, eve, http.MethodDelete, spacePath(globex, "/invitations/", toGlobex.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	hidden("a revoked invitation", bob, icon(toGlobex.Id))
	again := a.invite(t, eve, globex, bob.email)
	if _, size := a.shown(t, bob, icon(again.Id)); size != image.Pt(48, 48) {
		t.Errorf("a new invitation after the revoked one shows a picture of %v", size)
	}
	a.sql(t, "update invitations set expires_at = now() - interval '1 second' where id = $1", again.Id)
	hidden("an invitation that has run out", bob, icon(again.Id))

	// Accepted, it is used: the member sees the picture in the space from now on.
	if got := a.call(t, bob, http.MethodPut, "/api/v1/account/invitations/"+toAcme.Id.String()+"/acceptance", nil); got.status != http.StatusCreated {
		t.Fatalf("accept: status %d, body %q", got.status, got.body)
	}
	hidden("an accepted invitation", bob, want)
	if got, _ := a.shown(t, bob, *ofAcme.IconUrl); got.status != http.StatusOK {
		t.Errorf("the icon of the space for its new member: status %d", got.status)
	}
	// Somebody who is in already is not offered a new invitation to their space, nor its picture by that id.
	renewed := a.invite(t, ada, acme, bob.email)
	if _, isOffered := offered(bob)[renewed.Id]; isOffered {
		t.Error("a member is offered an invitation to their own space")
	}
	hidden("an invitation to a member", bob, icon(renewed.Id))

	// A deleted space offers nothing.
	last := a.invite(t, eve, globex, bob.email)
	if _, size := a.shown(t, bob, icon(last.Id)); size != image.Pt(48, 48) {
		t.Fatalf("the invitation before the space is deleted shows a picture of %v", size)
	}
	if got := a.call(t, eve, http.MethodPut, spacePath(globex, "/deletion"), object{"slug": "globex"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	hidden("a deleted space", bob, icon(last.Id))
}
