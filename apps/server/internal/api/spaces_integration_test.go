//go:build integration

package api_test

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
)

// spaces returns all spaces of who, page by page as a client collects them.
func (a *app) spaces(t *testing.T, who *person) []openapi.Space {
	t.Helper()
	return a.spacesInPagesOf(t, who, page.DefaultLimit)
}

func (a *app) spacesInPagesOf(t *testing.T, who *person, size int) []openapi.Space {
	t.Helper()
	var all []openapi.Space
	path := fmt.Sprintf("/api/v1/spaces?limit=%d", size)
	for range 100 {
		list := into[openapi.SpaceList](t, a.call(t, who, http.MethodGet, path, nil), http.StatusOK)
		if len(list.Items) > size {
			t.Fatalf("a page of %d holds %d spaces", size, len(list.Items))
		}
		all = append(all, list.Items...)
		if list.NextCursor == nil {
			return all
		}
		path = fmt.Sprintf("/api/v1/spaces?limit=%d&cursor=%s", size, *list.NextCursor)
	}
	t.Fatal("the list of spaces does not end")
	return nil
}

func slugs(spaces []openapi.Space) []string {
	found := []string{}
	for _, space := range spaces {
		found = append(found, space.Slug)
	}
	return found
}

// The target of M1: two people in two spaces, cleanly apart.
func TestTwoPeopleInTwoSpacesStayApart(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")

	created := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": " Acme Corp ", "slug": "acme", "icon": "🚀"})
	acme := into[openapi.Space](t, created, http.StatusCreated)
	if acme.Name != "Acme Corp" || acme.Slug != "acme" || acme.Icon != "🚀" || acme.Membership.Role != openapi.RoleOwner || acme.Deletion != nil {
		t.Fatalf("created space = %+v", acme)
	}
	// The search of a new space stems words in the language of whoever creates it.
	want := openapi.SpaceSettings{
		MembersMayInvite: false, MembersMayCreateChannels: true, MembersMayMentionChannel: true, InvitationLinksEnabled: true, LinkPreviews: true,
		MembersMayAddEmoji: true, SearchLanguage: openapi.SearchLanguageEn, ShowSeen: true,
	}
	if acme.Settings != want {
		t.Errorf("settings of a new space = %+v, want %+v", acme.Settings, want)
	}
	if location := created.header.Get("Location"); location != "/api/v1/spaces/"+acme.Id.String() {
		t.Errorf("Location = %q", location)
	}
	if created.header.Get("ETag") != acme.Etag || acme.Etag == "" {
		t.Errorf("ETag header %q, etag of the body %q", created.header.Get("ETag"), acme.Etag)
	}
	// The Location leads to what was created. Reading it, the owner also gets the numbers of the space.
	read := a.call(t, ada, http.MethodGet, created.header.Get("Location"), nil)
	got := into[openapi.Space](t, read, http.StatusOK)
	if got.Usage == nil || got.Usage.Members != 1 || got.Usage.Guests != 0 {
		t.Errorf("numbers of a new space = %+v, want one member and no guests", got.Usage)
	}
	got.Usage = nil
	if !reflect.DeepEqual(got, acme) || read.header.Get("ETag") != acme.Etag {
		t.Errorf("space read at its Location = %+v with ETag %q, created was %+v", got, read.header.Get("ETag"), acme)
	}
	globex := a.space(t, eve, "globex")

	if got := slugs(a.spaces(t, ada)); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("ada's spaces = %v", got)
	}
	if got := slugs(a.spaces(t, eve)); !slices.Equal(got, []string{"globex"}) {
		t.Errorf("eve's spaces = %v", got)
	}
	// The space of the other answers exactly like one that does not exist.
	foreign := a.call(t, eve, http.MethodGet, spacePath(acme), nil)
	missing := a.call(t, eve, http.MethodGet, "/api/v1/spaces/"+uuid.NewString(), nil)
	if !foreign.failed(t, http.StatusNotFound, "not_found") || !missing.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("foreign space: status %d %q; missing space: status %d %q", foreign.status, foreign.body, missing.status, missing.body)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(globex, "/members"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("members of a foreign space: status %d, body %q", got.status, got.body)
	}

	members := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	if len(members.Items) != 1 || members.Items[0].Id != acme.Membership.MemberId || members.Items[0].Name != "Ada" || members.Items[0].Role != openapi.RoleOwner {
		t.Errorf("members of a new space = %+v, want its creator as owner", members.Items)
	}
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'space.created' and actor_id = $2", acme.Id, acme.Membership.MemberId); n != 1 {
		t.Errorf("%d audit entries for the creation, want 1", n)
	}
}

func TestSpaceCreationChecksItsInput(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	a.space(t, ada, "acme")

	// The slug is unique across all spaces, also for somebody who cannot see the one that has it.
	if got := a.call(t, eve, http.MethodPost, "/api/v1/spaces", object{"name": "Other", "slug": "acme"}); !got.failed(t, http.StatusConflict, "slug_taken") {
		t.Errorf("taken slug: status %d, body %q", got.status, got.body)
	}
	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"nothing":            {object{}, []string{"name: required", "slug: required"}},
		"reserved slug":      {object{"name": "Admin", "slug": "admin"}, []string{"slug: reserved"}},
		"upper case slug":    {object{"name": "Acme", "slug": "Acme"}, []string{"slug: invalid"}},
		"slug with a dot":    {object{"name": "Acme", "slug": "acme.corp"}, []string{"slug: invalid"}},
		"encoded slug":       {object{"name": "Acme", "slug": "xn--mnchen-3ya"}, []string{"slug: invalid"}},
		"short slug":         {object{"name": "Acme", "slug": "a"}, []string{"slug: too_short"}},
		"long slug":          {object{"name": "Acme", "slug": strings.Repeat("a", 64)}, []string{"slug: too_long"}},
		"long name":          {object{"name": strings.Repeat("a", 81), "slug": "fine"}, []string{"name: too_long"}},
		"text as icon":       {object{"name": "Acme", "slug": "fine", "icon": "ACME"}, []string{"icon: invalid"}},
		"markup in the name": {object{"name": "A\u0000B", "slug": "fine"}, []string{"name: invalid"}},
	} {
		got := a.call(t, eve, http.MethodPost, "/api/v1/spaces", attempt.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}
	for name, body := range map[string]string{"no JSON": "{", "wrong type": `{"name": 1, "slug": "fine"}`, "no body": ""} {
		header := a.writing()
		header["Content-Type"] = "application/json"
		if got := a.request(t, eve.client, http.MethodPost, "/api/v1/spaces", header, strings.NewReader(body)); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.spaces(t, eve); len(got) != 0 {
		t.Errorf("rejected requests created the spaces %v", slugs(got))
	}
}

func TestSpaceLimits(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	for i := range 5 {
		a.space(t, ada, fmt.Sprintf("space-%d", i))
	}
	sixth := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "One more", "slug": "space-5"})
	if !sixth.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Fatalf("sixth space within a day: status %d, body %q", sixth.status, sixth.body)
	}
	// Leaving or deleting does not give the day's allowance back: the limit is about creating.
	first := a.spaces(t, ada)[0]
	if got := a.call(t, ada, http.MethodPut, spacePath(first, "/deletion"), object{"slug": first.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete space: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "One more", "slug": "space-5"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("after deleting one of five: status %d, body %q", got.status, got.body)
	}
	// A day later the allowance is back.
	a.sql(t, "update spaces set created_at = created_at - interval '25 hours'")
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "One more", "slug": "space-5"}); got.status != http.StatusCreated {
		t.Errorf("a day later: status %d, body %q", got.status, got.body)
	}

	// An account is in at most 50 spaces, however it got there.
	eve := a.person(t, "eve")
	for i := range 50 {
		id := uuid.New()
		a.sql(t, "insert into spaces (id, slug, name, created_at) values ($1, $2, $2, now() - interval '2 days')", id, fmt.Sprintf("seeded-%d", i))
		a.sql(t, "insert into memberships (space_id, id, account_id, role, status) values ($1, $2, $3, 'member', 'active')", id, uuid.New(), eve.id)
	}
	if got := a.call(t, eve, http.MethodPost, "/api/v1/spaces", object{"name": "Too many", "slug": "too-many"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("space number 51: status %d, body %q", got.status, got.body)
	}
	_, token := a.link(t, ada, a.spaces(t, ada)[0], nil)
	if got := a.call(t, eve, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("joining space number 51: status %d, body %q", got.status, got.body)
	}
	if n := len(a.spaces(t, eve)); n != 50 {
		t.Errorf("eve is in %d spaces, want the 50 she had", n)
	}
	// A space that is deleted is gone for its members and cannot be left any more; it does not hold a place.
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where slug = 'seeded-0'")
	if got := a.call(t, eve, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil); got.status != http.StatusCreated {
		t.Errorf("joining after one of the 50 spaces was deleted: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, eve, http.MethodPost, "/api/v1/spaces", object{"name": "Too many", "slug": "too-many"}); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("space number 51 after joining: status %d, body %q", got.status, got.body)
	}

	// Bringing a deleted space back is one more space for whoever does it: no way around the limit leads
	// through deleting a space, filling its place and restoring it.
	a.sql(t, "update memberships set role = 'owner' where account_id = $1 and space_id = (select id from spaces where slug = 'seeded-0')", eve.id)
	var deleted openapi.Space
	for _, space := range a.spaces(t, eve) {
		if space.Slug == "seeded-0" {
			deleted = space
		}
	}
	if deleted.Deletion == nil {
		t.Fatalf("eve does not see the deleted space she owns among %v", slugs(a.spaces(t, eve)))
	}
	if got := a.call(t, eve, http.MethodDelete, spacePath(deleted, "/deletion"), nil); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("restoring space number 51: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from spaces where slug = 'seeded-0' and deleted_at is not null"); n != 1 {
		t.Error("the space was restored although the request was refused")
	}
	a.sql(t, "update memberships set status = 'removed' where account_id = $1 and space_id = (select id from spaces where slug = 'seeded-1')", eve.id)
	if got := a.call(t, eve, http.MethodDelete, spacePath(deleted, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Errorf("restoring with a place free: status %d, body %q", got.status, got.body)
	}
}

// The limit of an account keeps the list of its spaces short but does not bound it: deleted spaces do not
// count, and others can reactivate the account elsewhere. So the list comes in pages like every other,
// and no space is out of reach because the list ended before it.
func TestSpacesAreListedInPagesLivingOnesFirst(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	seed := func(slug, name, role string, deleted bool) {
		t.Helper()
		id := uuid.New()
		a.sql(t, "insert into spaces (id, slug, name) values ($1, $2, $3)", id, slug, name)
		if deleted {
			a.sql(t, "update spaces set deleted_at = now() - interval '1 hour', purge_at = now() + interval '29 days' where id = $1", id)
		}
		a.sql(t, "insert into memberships (space_id, id, account_id, role, status) values ($1, $2, $3, $4, 'active')", id, uuid.New(), ada.id, role)
	}
	// By name alone the deleted ones would come first. Upper and lower case do not decide, and two spaces
	// of the same name both appear.
	seed("gone-b", "A gone b", "owner", true)
	seed("gone-a", "a gone a", "owner", true)
	seed("gone-foreign", "A gone, not mine to restore", "admin", true)
	seed("zeta", "zeta", "member", false)
	seed("beta", "Beta", "owner", false)
	seed("alpha", "alpha", "member", false)
	seed("twin-1", "Twin", "member", false)
	seed("twin-2", "twin", "member", false)
	a.space(t, eve, "eves")

	want := []string{"alpha", "beta", "twin", "twin", "zeta", "gone-a", "gone-b"}
	for _, size := range []int{1, 2, 3, page.MaxLimit} {
		got := slugs(a.spacesInPagesOf(t, ada, size))
		// The twins sort by their id, which the test does not know.
		for i, slug := range got {
			got[i] = strings.TrimRight(slug, "-12")
		}
		if !slices.Equal(got, want) {
			t.Errorf("spaces in pages of %d = %v, want %v", size, got, want)
		}
	}
	twins := map[string]bool{}
	for _, space := range a.spacesInPagesOf(t, ada, 1) {
		if strings.HasPrefix(space.Slug, "twin-") {
			twins[space.Slug] = true
		}
	}
	if len(twins) != 2 {
		t.Errorf("spaces of the same name in pages of one = %v, want both", twins)
	}
	whole := into[openapi.SpaceList](t, a.call(t, ada, http.MethodGet, "/api/v1/spaces", nil), http.StatusOK)
	if len(whole.Items) != len(want) || whole.NextCursor != nil {
		t.Errorf("list without a limit: %d spaces, next cursor %v", len(whole.Items), whole.NextCursor)
	}

	nul := base64.RawURLEncoding.EncodeToString([]byte(`{"d":false,"n":"a\u0000b","i":"00000000-0000-0000-0000-000000000000"}`))
	// Well-formed, but longer than any cursor the list hands out.
	long := base64.RawURLEncoding.EncodeToString([]byte(`{"d":false,"n":"` + strings.Repeat("a", page.MaxCursorLength) + `","i":"00000000-0000-0000-0000-000000000000"}`))
	for name, attempt := range map[string]struct{ query, field string }{
		"limit of zero":             {"limit=0", "limit: invalid"},
		"limit above the maximum":   {"limit=101", "limit: invalid"},
		"cursor nobody handed out":  {"cursor=AAAA", "cursor: invalid"},
		"cursor that is not base64": {"cursor=%25%25", "cursor: invalid"},
		"cursor with a zero byte":   {"cursor=" + nul, "cursor: invalid"},
		"cursor that is too long":   {"cursor=" + long, "cursor: invalid"},
	} {
		got := a.call(t, ada, http.MethodGet, "/api/v1/spaces?"+attempt.query, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{attempt.field}) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

// Members of a space are shown by name. An account without one, as Keycloak hands it over when the person
// registered with an address only, neither creates a space nor joins one.
func TestSpacesAreForPeopleWithAName(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	nameless := &person{email: "new@example.com", client: a.browser(t)}
	a.signIn(t, nameless.client, "kc-new", nameless.email)
	invitation := a.invite(t, ada, acme, nameless.email)
	_, token := a.link(t, ada, acme, nil)

	attempts := map[string]func() answer{
		"create a space": func() answer {
			return a.call(t, nameless, http.MethodPost, "/api/v1/spaces", object{"name": "Mine", "slug": "mine"})
		},
		"accept a link": func() answer { return a.call(t, nameless, http.MethodPut, acceptance(token), nil) },
		"accept an invitation to the account": func() answer {
			return a.call(t, nameless, http.MethodPut, "/api/v1/account/invitations/"+invitation.Id.String()+"/acceptance", nil)
		},
	}
	for name, attempt := range attempts {
		if got := attempt(); !got.failed(t, http.StatusConflict, "name_required") {
			t.Errorf("%s without a name: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.count(t, "select (select count(*) from spaces) + (select count(*) from memberships)"); n != 2 {
		t.Errorf("%d spaces and memberships after the refused attempts, want acme and its owner", n)
	}
	// Looking is allowed: the invitation is shown, so the person knows what the name is asked for.
	if got := a.call(t, nameless, http.MethodGet, "/api/v1/invitations/"+token, nil); got.status != http.StatusOK {
		t.Errorf("preview without a name: status %d, body %q", got.status, got.body)
	}

	account, _ := a.account(t, nameless)
	if got := a.call(t, nameless, http.MethodPatch, "/api/v1/account", object{"name": "Nia"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("choose a name: status %d, body %q", got.status, got.body)
	}
	if got := attempts["create a space"](); got.status != http.StatusCreated {
		t.Errorf("create a space with a name: status %d, body %q", got.status, got.body)
	}
	if got := attempts["accept an invitation to the account"](); got.status != http.StatusCreated {
		t.Errorf("accept with a name: status %d, body %q", got.status, got.body)
	}
}

func TestSpaceSettingsAreChangedByThoseWhoManageIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "admin")
	a.join(t, ada, acme, cy, "member")
	patch := func(who *person, body object, etag string) answer {
		t.Helper()
		if etag == "" {
			return a.call(t, who, http.MethodPatch, spacePath(acme), body)
		}
		return a.call(t, who, http.MethodPatch, spacePath(acme), body, ifMatch(etag))
	}

	if got := patch(cy, object{"name": "Mine"}, acme.Etag); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("member changes the space: status %d, body %q", got.status, got.body)
	}
	if got := patch(ada, object{"name": "Acme Inc"}, ""); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("without If-Match: status %d, body %q", got.status, got.body)
	}

	renamed := patch(bob, object{"name": "Acme Inc", "settings": object{"membersMayInvite": true}}, acme.Etag)
	updated := into[openapi.Space](t, renamed, http.StatusOK)
	if updated.Name != "Acme Inc" || !updated.Settings.MembersMayInvite || !updated.Settings.InvitationLinksEnabled || updated.Etag == acme.Etag {
		t.Fatalf("after the admin's change: %+v", updated)
	}
	if renamed.header.Get("ETag") != updated.Etag {
		t.Errorf("ETag header %q, etag of the body %q", renamed.header.Get("ETag"), updated.Etag)
	}
	if updated.Membership.Role != openapi.RoleAdmin {
		t.Errorf("the answer shows the membership %+v, want the admin's own", updated.Membership)
	}
	// ada still has the form open that she loaded before bob saved.
	if got := patch(ada, object{"icon": "🌵"}, acme.Etag); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("change based on the replaced state: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK); got.Icon != "" || got.Name != "Acme Inc" {
		t.Errorf("the rejected change went through: %+v", got)
	}

	same := into[openapi.Space](t, patch(ada, object{"name": "Acme Inc", "settings": object{"membersMayInvite": true}}, updated.Etag), http.StatusOK)
	if same.Etag != updated.Etag {
		t.Errorf("a change without effect moved the etag from %s to %s", updated.Etag, same.Etag)
	}
	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"empty name":   {object{"name": ""}, []string{"name: required"}},
		"text as icon": {object{"icon": "<b>"}, []string{"icon: invalid"}},
	} {
		got := patch(ada, attempt.body, updated.Etag)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v", name, got.status, got.fields(t))
		}
	}
	// The slug is not part of what can be changed; a body that names it changes nothing.
	if got := into[openapi.Space](t, patch(ada, object{"slug": "other"}, updated.Etag), http.StatusOK); got.Slug != "acme" || got.Etag != updated.Etag {
		t.Errorf("a slug in the body changed the space to %+v", got)
	}

	var changed string
	if err := a.database.Owner(t).QueryRow(t.Context(),
		"select data->>'changed' from audit_events where space_id = $1 and action = 'space.updated'", acme.Id).Scan(&changed); err != nil {
		t.Fatalf("audit entry of the change: %v", err)
	}
	if changed != `["name", "settings.membersMayInvite"]` {
		t.Errorf("audit entry names the changes %s", changed)
	}
}

func TestDeletedSpaceIsGoneForMembersAndCanBeRestoredByOwners(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "owner")
	a.join(t, ada, acme, cy, "admin")
	a.mails(t, ada.email, 1) // bob became an owner
	a.mails(t, bob.email, 1)
	deletion := spacePath(acme, "/deletion")

	if got := a.call(t, ada, http.MethodGet, deletion, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("deletion of a space that is not deleted: status %d, body %q", got.status, got.body)
	}
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		var body any
		if method == http.MethodPut {
			body = object{"slug": "acme"}
		}
		if got := a.call(t, cy, method, deletion, body); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("admin, %s deletion: status %d, body %q", method, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodPut, deletion, object{"slug": "acme-typo"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"slug: invalid"}) {
		t.Errorf("deletion confirmed with another slug: status %d, body %q", got.status, got.body)
	}

	before := time.Now()
	first := a.call(t, ada, http.MethodPut, deletion, object{"slug": "acme"})
	deleted := into[openapi.SpaceDeletion](t, first, http.StatusCreated)
	if got := first.header.Get("Location"); got != deletion {
		t.Errorf("Location of the new deletion = %q, want %q", got, deletion)
	}
	if grace := deleted.PurgeAt.Sub(deleted.DeletedAt); grace != 30*24*time.Hour || deleted.DeletedAt.Before(before.Add(-time.Minute)) {
		t.Errorf("deletion = %+v, want 30 days until the space is removed", deleted)
	}
	// Deleting again changes nothing, whoever of the owners does it, and says so: nothing was created.
	if again := into[openapi.SpaceDeletion](t, a.call(t, bob, http.MethodPut, deletion, object{"slug": "acme"}), http.StatusOK); !again.DeletedAt.Equal(deleted.DeletedAt) || !again.PurgeAt.Equal(deleted.PurgeAt) {
		t.Errorf("second deletion = %+v, want the first %+v", again, deleted)
	}

	// For the admin the space is gone, in the list and under its id.
	if got := a.spaces(t, cy); len(got) != 0 {
		t.Errorf("a deleted space is still in the list of a non-owner: %v", slugs(got))
	}
	for _, path := range []string{spacePath(acme), spacePath(acme, "/members"), deletion} {
		if got := a.call(t, cy, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("non-owner reads %s of a deleted space: status %d, body %q", path, got.status, got.body)
		}
	}
	// The owners still see it, marked as deleted, but cannot use it.
	listed := a.spaces(t, bob)
	if len(listed) != 1 || listed[0].Deletion == nil || !listed[0].Deletion.PurgeAt.Equal(deleted.PurgeAt) {
		t.Fatalf("owner's list after the deletion = %+v", listed)
	}
	if got := into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK); got.Deletion == nil {
		t.Error("the deleted space does not show its deletion to an owner")
	}
	if got := into[openapi.SpaceDeletion](t, a.call(t, bob, http.MethodGet, deletion, nil), http.StatusOK); !got.PurgeAt.Equal(deleted.PurgeAt) {
		t.Errorf("deletion read by the other owner = %+v", got)
	}
	for _, attempt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, spacePath(acme, "/members"), nil},
		{http.MethodPatch, spacePath(acme), object{"name": "Back"}},
		{http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}},
	} {
		got := a.call(t, ada, attempt.method, attempt.path, attempt.body, ifMatch(listed[0].Etag))
		if !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("owner, %s %s on a deleted space: status %d, body %q", attempt.method, attempt.path, got.status, got.body)
		}
	}

	// Every owner hears about it, in their language, and nobody else.
	a.call(t, bob, http.MethodGet, "/api/v1/account", nil)
	notice := a.mails(t, bob.email, 2)[1]
	if !strings.Contains(notice.Subject, "Acme") || !strings.Contains(notice.Body, "Ada") || !strings.Contains(notice.Body, a.origin+"/s/acme") {
		t.Errorf("notice about the deletion:\n%s\n%s", notice.Subject, notice.Body)
	}
	a.mails(t, ada.email, 2)
	if got := a.outbox.To(cy.email); len(got) != 0 {
		t.Errorf("an admin got %d notices meant for owners", len(got))
	}

	// The other owner takes it back.
	if got := a.call(t, bob, http.MethodDelete, deletion, nil); got.status != http.StatusNoContent {
		t.Fatalf("restore: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodDelete, deletion, nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("restore of a space that is not deleted: status %d, body %q", got.status, got.body)
	}
	if got := slugs(a.spaces(t, cy)); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("after the restore the admin sees %v", got)
	}
	if got := into[openapi.Space](t, a.call(t, cy, http.MethodGet, spacePath(acme), nil), http.StatusOK); got.Deletion != nil {
		t.Errorf("restored space still shows the deletion %+v", got.Deletion)
	}
	a.mails(t, ada.email, 3)
	a.mails(t, bob.email, 3)
	for _, action := range []string{"space.deleted", "space.restored"} {
		if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = $2", acme.Id, action); n != 1 {
			t.Errorf("%d audit entries %s, want 1", n, action)
		}
	}
}

// After the grace period nobody restores the space any more, and worker removes it with everything in it.
func TestDeletedSpaceIsRemovedForGoodAfterTheGracePeriod(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, kept := a.space(t, ada, "acme"), a.space(t, ada, "kept")
	recent := a.space(t, ada, "recent")
	a.link(t, ada, acme, nil)
	// Somebody has a role of the space, and a domain opens it.
	a.joinWith(t, ada, acme, a.person(t, "bob"), openapi.ChannelsCreate)
	a.provenDomain(t, ada, acme, "acme.example")
	for _, space := range []openapi.Space{acme, recent} {
		if got := a.call(t, ada, http.MethodPut, spacePath(space, "/deletion"), object{"slug": space.Slug}); got.status != http.StatusCreated {
			t.Fatalf("delete %s: status %d, body %q", space.Slug, got.status, got.body)
		}
	}
	a.sql(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", acme.Id)

	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("restore after the grace period: status %d, body %q", got.status, got.body)
	}

	a.startWorker(t)
	eventually(t, "the removal of the space", func() bool {
		return a.count(t, "select count(*) from spaces where id = $1", acme.Id) == 0
	})
	for _, table := range []string{"memberships", "space_roles", "space_domains", "invitations", "audit_events"} {
		if n := a.count(t, "select count(*) from "+table+" where space_id = $1", acme.Id); n != 0 {
			t.Errorf("%d rows of %s are left of the removed space", n, table)
		}
	}
	if got := slugs(a.spaces(t, ada)); !slices.Equal(got, []string{"kept", "recent"}) {
		t.Errorf("after the removal ada has the spaces %v, want the untouched one and the one still in its grace period", got)
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1", kept.Id); n != 1 {
		t.Errorf("the untouched space has %d memberships, want 1", n)
	}
	// The slug is free again.
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Acme again", "slug": "acme"}); got.status != http.StatusCreated {
		t.Errorf("reusing the slug of a removed space: status %d, body %q", got.status, got.body)
	}
}
