//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Colors of one's own and light or dark (docs/specification.md 3.16).

var plum = object{"navigation": "#3B1A3E", "selected": "#6a3a6e", "accent": "#D9822B", "background": "#ffffff"}

// colorsIn returns the colors of who's own membership in space, as the list of their spaces says.
func (a *app) colorsIn(t *testing.T, who *person, space openapi.Space) *openapi.ThemeColors {
	t.Helper()
	for _, item := range a.spaces(t, who) {
		if item.Id == space.Id {
			return item.Membership.Colors
		}
	}
	t.Fatalf("%s is not in %s", who.name, space.Slug)
	return nil
}

// The scheme is a setting of the account like the skin tone: saved with the profile against the state that was
// read, and the same on every device.
func TestTheColorSchemeIsPartOfTheProfile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	scheme := func(account openapi.Account) openapi.ColorScheme {
		t.Helper()
		if account.ColorScheme == nil {
			t.Fatalf("the profile names no color scheme: %+v", account)
		}
		return *account.ColorScheme
	}
	account, _ := a.account(t, ada)
	if got := scheme(account); got != openapi.ColorSchemeSystem {
		t.Fatalf("scheme of a new account = %q, want system", got)
	}

	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "dark"}); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}
	dark := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "dark"}, ifMatch(account.Etag)), http.StatusOK)
	if scheme(dark) != openapi.ColorSchemeDark || dark.Etag == account.Etag || dark.Name != account.Name {
		t.Fatalf("after the change: %+v (etag before %s)", dark, account.Etag)
	}
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "light"}, ifMatch(account.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change based on the replaced state: status %d, body %q", got.status, got.body)
	}
	phone := &person{client: a.browser(t)}
	a.signIn(t, phone.client, "kc-ada", ada.email)
	if seen, _ := a.account(t, phone); scheme(seen) != openapi.ColorSchemeDark || seen.Etag != dark.Etag {
		t.Errorf("the other device sees %+v", seen)
	}
	same := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "dark"}, ifMatch(dark.Etag)), http.StatusOK)
	if same.Etag != dark.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", dark.Etag, same.Etag)
	}
	for name, value := range map[string]any{"unknown": "custom", "empty": "", "a number": 1} {
		got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": value}, ifMatch(dark.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "custom"}, ifMatch(dark.Etag)); !slices.Equal(got.fields(t), []string{"colorScheme: invalid"}) {
		t.Errorf("unknown scheme: fields %v", got.fields(t))
	}
	back := into[openapi.Account](t, a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"colorScheme": "system"}, ifMatch(dark.Etag)), http.StatusOK)
	if scheme(back) != openapi.ColorSchemeSystem {
		t.Errorf("after going back: %+v", back)
	}
}

// Only the member sets their colors, in lower case; their tabs hear it, nobody else sees them, and they stay
// through everything but taking the colors away.
func TestAMemberSetsAndClearsTheirOwnColors(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	adaMember := acme.Membership.MemberId
	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)

	if got := a.colorsIn(t, ada, acme); got != nil {
		t.Fatalf("colors of a new membership = %+v, want none", got)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"colors": plum}); got.status != http.StatusOK {
		t.Fatalf("set: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	want := openapi.ThemeColors{Navigation: "#3b1a3e", Selected: "#6a3a6e", Accent: "#d9822b", Background: "#ffffff"}
	if got := a.colorsIn(t, ada, acme); got == nil || *got != want {
		t.Fatalf("colors after setting = %+v, want %+v", got, want)
	}
	// The same colors again are no change: no tab hears of it.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"colors": want}); got.status != http.StatusOK {
		t.Fatalf("set again: status %d, body %q", got.status, got.body)
	}
	// Nobody else sees them: not Bob in his own membership, not in Ada's entry, not in the list of members.
	if got := a.colorsIn(t, bob, acme); got != nil {
		t.Errorf("bob's membership carries colors %+v", got)
	}
	for _, path := range []string{memberPath(acme, adaMember), spacePath(acme, "/members")} {
		if got := a.call(t, bob, http.MethodGet, path, nil); got.status != http.StatusOK || strings.Contains(string(got.body), "#3b1a3e") || strings.Contains(string(got.body), `"colors"`) {
			t.Errorf("%s shows bob status %d, body %q", path, got.status, got.body)
		}
	}
	// Another field leaves them as they are.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"away": true}); got.status != http.StatusOK {
		t.Fatalf("away: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	if got := a.colorsIn(t, ada, acme); got == nil || *got != want {
		t.Errorf("colors after setting away = %+v", got)
	}
	// null takes them away.
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, adaMember), object{"colors": nil}); got.status != http.StatusOK {
		t.Fatalf("clear: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "memberships.changed")
	if got := a.colorsIn(t, ada, acme); got != nil {
		t.Errorf("colors after clearing = %+v", got)
	}
	l.quiet(t, adaTab, bobTab)

	// Bob's own work the same way, in his own membership only.
	if got := a.call(t, bob, http.MethodPatch, memberPath(acme, bobMember.Id), object{"colors": plum}); got.status != http.StatusOK {
		t.Fatalf("bob sets his: status %d, body %q", got.status, got.body)
	}
	bobTab.hears(t, "memberships.changed")
	l.quiet(t, adaTab, bobTab)
	if got := a.colorsIn(t, ada, acme); got != nil {
		t.Errorf("bob's colors reached ada's membership: %+v", got)
	}
}

// Nobody sets the colors of somebody else, not even an owner or an admin.
func TestNobodySetsTheColorsOfSomebodyElse(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "admin")
	before := a.fingerprint(t)
	for _, attempt := range []struct {
		name   string
		who    *person
		member uuid.UUID
	}{
		{"a member for the owner", bob, acme.Membership.MemberId},
		{"the owner for a member", ada, bobMember.Id},
		{"an admin for a member", cy, bobMember.Id},
		{"an admin for the owner", cy, acme.Membership.MemberId},
	} {
		for _, colors := range []any{plum, nil} {
			got := a.call(t, attempt.who, http.MethodPatch, memberPath(acme, attempt.member), object{"colors": colors})
			if !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s (%v): status %d, body %q", attempt.name, colors, got.status, got.body)
			}
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("refused requests changed something in the database")
	}
}

func TestAColorThatIsNotHexIsRefused(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	path := memberPath(acme, acme.Membership.MemberId)
	with := func(key string, value any) object {
		colors := object{}
		for name, color := range plum {
			colors[name] = color
		}
		if value == nil {
			delete(colors, key)
		} else {
			colors[key] = value
		}
		return object{"colors": colors}
	}
	for name, test := range map[string]struct {
		body   object
		fields []string
	}{
		"three digits":  {with("navigation", "#fff"), []string{"colors.navigation: invalid"}},
		"without #":     {with("selected", "6a3a6e"), []string{"colors.selected: invalid"}},
		"not hex":       {with("accent", "#d9822g"), []string{"colors.accent: invalid"}},
		"a name":        {with("background", "white"), []string{"colors.background: invalid"}},
		"missing":       {with("background", nil), []string{"colors.background: invalid"}},
		"not an object": {object{"colors": "#3b1a3e,#6a3a6e,#d9822b,#ffffff"}, []string{"colors: invalid"}},
		"a number":      {with("navigation", 3), []string{"colors: invalid"}},
		"with an alpha": {with("navigation", "#3b1a3eff"), []string{"colors.navigation: invalid"}},
		"with a space":  {with("navigation", " #3b1a3e"), []string{"colors.navigation: invalid"}},
		"two are wrong": {object{"colors": object{"navigation": "x", "selected": "#000000", "accent": "#000000", "background": "y"}}, []string{"colors.navigation: invalid", "colors.background: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPatch, path, test.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), test.fields)
		}
	}
	if got := a.colorsIn(t, ada, acme); got != nil {
		t.Errorf("a refused request left colors %+v", got)
	}
}

// The colors belong to the membership like its picture: leaving or being removed takes them away, being
// deactivated keeps them.
func TestTheColorsGoWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	for _, member := range []struct {
		who *person
		id  uuid.UUID
	}{{bob, bobMember.Id}, {cy, cyMember.Id}} {
		if got := a.call(t, member.who, http.MethodPatch, memberPath(acme, member.id), object{"colors": plum}); got.status != http.StatusOK {
			t.Fatalf("set: status %d, body %q", got.status, got.body)
		}
	}

	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, bobMember.Id), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d, body %q", got.status, got.body)
	}
	if got := a.colorsIn(t, bob, acme); got == nil || got.Navigation != "#3b1a3e" {
		t.Errorf("colors after being deactivated and back = %+v, want them kept", got)
	}

	// Bob leaves, Cy is removed; both come back through a new invitation without colors.
	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, bobMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, cyMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	if left := a.count(t, `select count(*) from memberships where space_id = $1 and colors is not null`, acme.Id); left != 0 {
		t.Errorf("%d memberships that ended keep their colors", left)
	}
	a.join(t, ada, acme, bob, "member")
	a.join(t, ada, acme, cy, "member")
	for _, who := range []*person{bob, cy} {
		if got := a.colorsIn(t, who, acme); got != nil {
			t.Errorf("%s came back with colors %+v", who.name, got)
		}
	}
}

// Somebody from another space cannot touch a member's colors here, not even with their own member ID from
// there; their own colors stay in their own space.
func TestColorsAreClosedToOtherSpaces(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	globex := a.space(t, eve, "globex")
	before := a.fingerprint(t)
	for _, member := range []uuid.UUID{acme.Membership.MemberId, globex.Membership.MemberId} {
		got := a.call(t, eve, http.MethodPatch, memberPath(acme, member), object{"colors": plum})
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("eve on acme's member %s: status %d, body %q", member, got.status, got.body)
		}
	}
	// Ada's member ID in a space she does not belong to leads nowhere either.
	if got := a.call(t, ada, http.MethodPatch, memberPath(globex, acme.Membership.MemberId), object{"colors": plum}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("ada on globex: status %d, body %q", got.status, got.body)
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests from another space changed something in the database")
	}
	if got := a.call(t, eve, http.MethodPatch, memberPath(globex, globex.Membership.MemberId), object{"colors": plum}); got.status != http.StatusOK {
		t.Fatalf("eve in her own space: status %d, body %q", got.status, got.body)
	}
	if got := a.colorsIn(t, ada, acme); got != nil {
		t.Errorf("eve's colors reached acme: %+v", got)
	}
}
