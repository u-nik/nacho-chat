//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

const (
	adminSpaces  = "/api/v1/admin/spaces"
	adminLookups = "/api/v1/admin/account-lookups"
)

// What suspending and lifting it write into the table of the spaces, for the tests of what happens in a suspended space
// that need no platform admin.
const (
	suspendInTheDatabase = "update spaces set suspended_at = now(), suspension_reason = 'reported' where id = $1"
	openInTheDatabase    = "update spaces set suspended_at = null, suspension_reason = null where id = $1"
)

func adminSpacePath(space openapi.Space, rest ...string) string {
	return adminSpaces + "/" + space.Id.String() + strings.Join(rest, "")
}

// administered is an installation whose platform admin is root.
func administered(t *testing.T) (*app, *person) {
	t.Helper()
	a := newAppWith(t, rootIsPlatformAdmin(everybody))
	return a, a.platformAdmin(t, "root")
}

// suspend suspends the space as the platform admin.
func (a *app) suspend(t *testing.T, root *person, space openapi.Space, reason string) openapi.PlatformSpaceDetail {
	t.Helper()
	return into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodPut, adminSpacePath(space, "/suspension"), object{"reason": reason}), http.StatusOK)
}

func (a *app) unsuspend(t *testing.T, root *person, space openapi.Space) openapi.PlatformSpaceDetail {
	t.Helper()
	return into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodDelete, adminSpacePath(space, "/suspension"), nil), http.StatusOK)
}

// lookUp asks as the platform admin for the account with an address.
func (a *app) lookUp(t *testing.T, root *person, address string) openapi.PlatformAccount {
	t.Helper()
	return into[openapi.PlatformAccount](t, a.call(t, root, http.MethodPost, adminLookups, object{"email": address}), http.StatusOK)
}

// platformLog is what the log of the platform admins holds, the oldest entry first.
type platformEntry struct {
	action, targetType, data string
	actor                    uuid.UUID
	target                   *uuid.UUID
}

func (a *app) platformLog(t *testing.T) []platformEntry {
	t.Helper()
	rows, err := a.Owner(t).Query(context.Background(), "select action, target_type, data::text, actor_id, target_id from platform_audit_events order by created_at, id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var log []platformEntry
	for rows.Next() {
		var entry platformEntry
		if err := rows.Scan(&entry.action, &entry.targetType, &entry.data, &entry.actor, &entry.target); err != nil {
			t.Fatal(err)
		}
		log = append(log, entry)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return log
}

// fieldsOf are the names of all fields of a JSON value, each with the path to it; what is in a list has the path of the
// list.
func fieldsOf(t *testing.T, body []byte) []string {
	t.Helper()
	var value any
	if err := json.Unmarshal(body, &value); err != nil {
		t.Fatalf("body is not JSON: %q", body)
	}
	found := map[string]bool{}
	var walk func(value any, path string)
	walk = func(value any, path string) {
		switch value := value.(type) {
		case map[string]any:
			for key, inner := range value {
				found[path+key] = true
				walk(inner, path+key+".")
			}
		case []any:
			for _, inner := range value {
				walk(inner, path)
			}
		}
	}
	walk(value, "")
	return slices.Sorted(maps.Keys(found))
}

// administration are the operations of the platform admins.
func administration(t *testing.T) []api.Operation {
	t.Helper()
	var found []api.Operation
	for _, op := range api.LoadDescription(t).Operations {
		if strings.HasPrefix(op.Path, "/api/v1/admin/") {
			found = append(found, op)
		}
	}
	if len(found) < 6 {
		t.Fatalf("only %d operations are for platform admins; the description lost some or the test does not find them", len(found))
	}
	return found
}

// For everybody who is no platform admin there is no administration, whoever they are in a space: every operation the
// description has under /admin answers like a path that does not exist, and changes nothing. A new one is covered the
// moment it enters the description. For a platform admin each of them is there.
func TestTheAdministrationDoesNotExistForWhoIsNoPlatformAdmin(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	w := a.world(t)
	eve := a.person(t, "eve")
	operations := administration(t)
	header := func(op api.Operation) map[string]string {
		if op.Method == http.MethodGet {
			return map[string]string{}
		}
		return a.writing()
	}

	before := a.fingerprint(t)
	for _, op := range operations {
		for name, who := range map[string]*person{"the owner of the space": w.owner, "somebody outside": eve} {
			if got := a.send(t, who.client, w, op, w.space.Id, w.member, header(op)); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s by %s: status %d, body %q, want 404 not_found", op.ID, name, got.status, got.body)
			}
		}
		if got := a.send(t, a.script(), w, op, w.space.Id, w.member, map[string]string{"Authorization": "Bearer " + w.botSecret}); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s by a bot: status %d, body %q, want 403 forbidden", op.ID, got.status, got.body)
		}
	}
	// Nor does a request that cannot be read tell that there is one.
	for _, broken := range []struct{ method, path, body string }{
		{http.MethodGet, adminSpaces + "/no-id", ""},
		{http.MethodGet, adminSpaces + "?limit=many", ""},
		{http.MethodPut, adminSpacePath(w.space, "/suspension"), "{"},
	} {
		header := a.writing()
		header["Content-Type"] = "application/json"
		for name, asked := range map[string]struct {
			client *http.Client
			status int
			code   string
		}{
			"the owner of the space": {w.owner.client, http.StatusNotFound, "not_found"},
			"somebody signed out":    {a.browser(t), http.StatusUnauthorized, "unauthenticated"},
			"a platform admin":       {root.client, http.StatusBadRequest, "invalid_request"},
		} {
			if got := a.request(t, asked.client, broken.method, broken.path, header, strings.NewReader(broken.body)); !got.failed(t, asked.status, asked.code) {
				t.Errorf("%s %s by %s: status %d, body %q, want %d %s", broken.method, broken.path, name, got.status, got.body, asked.status, asked.code)
			}
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests of somebody who is no platform admin changed something in the database")
	}
	// Nobody else learns from the profile that there is an administration.
	for _, who := range []*person{w.owner, eve, root} {
		account, _ := a.account(t, who)
		if want := who == root; account.PlatformAdmin == nil || *account.PlatformAdmin != want {
			t.Errorf("platformAdmin of %s = %v, want %t", who.name, account.PlatformAdmin, want)
		}
	}

	inOrder(operations)
	a.suspend(t, root, w.space, "so that there is something to lift")
	for _, op := range operations {
		if got := a.send(t, root.client, w, op, w.space.Id, w.member, header(op)); got.status != http.StatusOK {
			t.Errorf("%s by a platform admin: status %d, body %q", op.ID, got.status, got.body)
		}
	}
	// It makes nobody a member: what is in the space stays closed.
	for _, path := range []string{spacePath(w.space), spacePath(w.space, "/members"), conversationPath(w.space, w.channel.Id, "/messages")} {
		if got := a.call(t, root, http.MethodGet, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("a platform admin reads %s: status %d, body %q", path, got.status, got.body)
		}
	}
}

// What a platform admin reads of a space and of an account is what docs/specification.md 3.37 lists and nothing else: no
// content, no member but the owners. The keys of every answer are compared, so that a field that comes later fails here.
func TestAPlatformAdminReadsNothingButWhatIsListed(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	w := a.world(t)
	gil := a.person(t, "gil")
	a.guest(t, w.owner, w.space, gil, a.channel(t, w.owner, w.space, "with-guests", nil).Id)
	last := a.say(t, w.owner, w.space, w.channel.Id, "the last word")
	a.suspend(t, root, w.space, "reported for spam")
	if got := a.call(t, root, http.MethodPut, adminSpacePath(w.space, "/deletion"), object{"slug": w.space.Slug}); got.status != http.StatusOK {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}

	space := []string{
		"createdAt", "deletion", "deletion.deletedAt", "deletion.purgeAt", "deletion.purgeStartedAt", "guests", "id", "lastMessageAt", "members", "name", "plan",
		"slug", "storageUsed", "suspension", "suspension.reason", "suspension.suspendedAt",
	}
	under := func(path string, fields []string) []string {
		found := []string{path}
		for _, field := range fields {
			found = append(found, path+"."+field)
		}
		return found
	}
	detail := slices.Concat(under("owners", []string{"email", "name"}), under("space", space))
	allowed := map[string][]string{
		"listPlatformSpaces": append(under("items", space), "nextCursor"),
		"getPlatformSpace":   detail, "putPlatformSpaceSuspension": detail, "putPlatformSpaceDeletion": detail,
		"deletePlatformSpaceSuspension": detail,
		"createPlatformAccountLookup":   {"exists", "lastSignedInAt", "spaces"},
	}
	// The bodies of the other tests name an account that does not exist.
	operations := administration(t)
	inOrder(operations)
	for _, op := range operations {
		header := map[string]string{}
		if op.Method != http.MethodGet {
			header = a.writing()
		}
		got := a.send(t, root.client, w, op, w.space.Id, w.member, header)
		if op.ID == "createPlatformAccountLookup" {
			got = a.call(t, root, http.MethodPost, adminLookups, object{"email": gil.email})
		}
		if got.status != http.StatusOK {
			t.Errorf("%s: status %d, body %q", op.ID, got.status, got.body)
			continue
		}
		for _, field := range fieldsOf(t, got.body) {
			if !slices.Contains(allowed[op.ID], field) {
				t.Errorf("%s answers with the field %s, which a platform admin does not read", op.ID, field)
			}
		}
		for _, secret := range []string{"mia", "gil", "the last word", "with-guests", w.channel.Name, "Mia is on vacation"} {
			if strings.Contains(strings.ToLower(string(got.body)), strings.ToLower(secret)) {
				t.Errorf("%s tells a platform admin of %q: %q", op.ID, secret, got.body)
			}
		}
	}

	read := into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodGet, adminSpacePath(w.space), nil), http.StatusOK)
	if got := read.Space; got.Id != w.space.Id || got.Name != w.space.Name || got.Slug != w.space.Slug || got.Members != 2 || got.Guests != 1 ||
		got.Plan == "" || got.Deletion == nil || got.StorageUsed != int64(len("for everybody here")) ||
		got.LastMessageAt == nil || !got.LastMessageAt.Equal(last.CreatedAt) || !got.CreatedAt.Equal(w.space.CreatedAt) {
		t.Errorf("the space reads %+v", got)
	}
	if len(read.Owners) != 1 || read.Owners[0].Name != "Ada" || read.Owners[0].Email != w.owner.email {
		t.Errorf("the owners read %+v", read.Owners)
	}
}

// The list runs from the newest space down, in pages, and finds a space by a part of its name or its address.
func TestAPlatformAdminFindsASpace(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	ada := a.person(t, "ada")
	for _, slug := range []string{"acme", "globex", "acme-two", "initech"} {
		a.space(t, ada, slug)
	}
	list := func(query string) openapi.PlatformSpaceList {
		t.Helper()
		return into[openapi.PlatformSpaceList](t, a.call(t, root, http.MethodGet, adminSpaces+query, nil), http.StatusOK)
	}
	found := func(list openapi.PlatformSpaceList) []string {
		names := []string{}
		for _, space := range list.Items {
			names = append(names, space.Slug)
		}
		return names
	}
	if got := list(""); !slices.Equal(found(got), []string{"initech", "acme-two", "globex", "acme"}) || got.NextCursor != nil {
		t.Errorf("all spaces = %v", found(got))
	}
	var paged []string
	query := "?limit=3"
	for range 3 {
		page := list(query)
		paged = append(paged, found(page)...)
		if page.NextCursor == nil {
			break
		}
		query = "?limit=3&cursor=" + url.QueryEscape(*page.NextCursor)
	}
	if !slices.Equal(paged, []string{"initech", "acme-two", "globex", "acme"}) {
		t.Errorf("page by page = %v", paged)
	}
	for search, want := range map[string][]string{
		"ACME": {"acme-two", "acme"}, "e-two": {"acme-two"}, "lobe": {"globex"}, "nowhere": {},
		// What means something to a pattern of the database is looked for as it is.
		"%": {}, "_": {}, `\`: {},
	} {
		if got := found(list("?query=" + url.QueryEscape(search))); !slices.Equal(got, want) {
			t.Errorf("search for %q = %v, want %v", search, got, want)
		}
	}
	// A space nobody has written in yet has no last message; one that is suspended or deleted is in the list as well.
	empty := list("?query=globex").Items[0]
	if empty.LastMessageAt != nil || empty.Suspension != nil || empty.Deletion != nil || empty.Members != 1 || empty.Guests != 0 || empty.StorageUsed != 0 {
		t.Errorf("an empty space reads %+v", empty)
	}
	if got := a.call(t, root, http.MethodGet, adminSpaces+"/"+uuid.NewString(), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a space that does not exist: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, root, http.MethodGet, adminSpaces+"?cursor=nonsense", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("a cursor nobody gave out: status %d, body %q", got.status, got.body)
	}
}

// The rule for a deleted space holds for a suspended one, for every operation the description has for a space: to whoever
// is no owner it does not exist, whatever they were in it. An owner is left with what leads out of it: they read that it
// is suspended and why, take their export and delete it.
func TestEveryOperationOnASuspendedSpaceIsClosedToItsMembers(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	w := a.world(t)
	ada := w.owner
	max, gil := a.person(t, "max"), a.person(t, "gil")
	maxMember := a.join(t, ada, w.space, max, "admin").Id
	gilMember := a.guest(t, ada, w.space, gil, a.channel(t, ada, w.space, "with-guests", nil).Id).Id
	cy := a.person(t, "cy")
	cyMember := a.join(t, ada, w.space, cy, "member").Id
	hook := a.webhook(t, ada, w.space, w.channel.Id, object{"botId": w.bot.Id})
	system := a.commandReceiver(t, answers(`{"responseType": "ephemeral", "text": "on it"}`))
	a.customCommand(t, ada, w.space, object{"name": "build", "url": system.url, "botId": w.bot.Id})
	a.ran(t, ada, w.space, w.channel.Id, "/build")
	later := system.calls[0].call.ResponseUrl
	invited := a.person(t, "fay")
	invitation := a.invite(t, ada, w.space, invited.email)
	w = a.refreshed(t, w)

	suspended := a.suspend(t, root, w.space, "reported for spam")
	if suspended.Space.Suspension == nil || *suspended.Space.Suspension.Reason != "reported for spam" {
		t.Fatalf("suspended = %+v", suspended.Space)
	}

	a.closedTo(t, w, []outsider{
		{"an admin of the space", max, []uuid.UUID{w.member, maxMember}},
		{"a member", cy, []uuid.UUID{w.member, cyMember}},
		{"a guest", gil, []uuid.UUID{w.member, gilMember}},
	})

	// What comes from outside, with a secret instead of a membership.
	before := a.fingerprint(t)
	bot := map[string]string{"Authorization": "Bearer " + w.botSecret}
	for _, op := range api.LoadDescription(t).Operations {
		if !strings.HasPrefix(op.Path, "/api/v1/spaces/") || op.Token == "forbidden" {
			continue
		}
		if got := a.send(t, a.script(), w, op, w.space.Id, w.bot.Id, bot); got.status != http.StatusUnauthorized && got.status != http.StatusNotFound {
			t.Errorf("%s by a bot of the space: status %d, body %q", op.ID, got.status, got.body)
		}
	}
	for what, address := range map[string]string{"an incoming webhook": hook.Url, "the later answer of a command": later} {
		if got := a.hook(t, address, object{"text": "still here"}, nil); got.status != http.StatusNotFound {
			t.Errorf("%s: status %d, body %q", what, got.status, got.body)
		}
	}
	if got := a.acceptAsAccount(t, invited, invitation.Id); got.status < 400 {
		t.Errorf("an invitation into the space is accepted: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, root, http.MethodPut, acceptance(w.token), nil); got.status < 400 {
		t.Errorf("a link into the space is accepted: status %d, body %q", got.status, got.body)
	}

	// An owner: everything but the way out is closed to them too.
	wayOut := map[string]int{
		"getSpace": http.StatusOK, "getSpaceIcon": http.StatusOK,
		// It is not deleted, so there is no deletion to read or to take back.
		"getSpaceDeletion": http.StatusNotFound, "deleteSpaceDeletion": http.StatusNotFound,
	}
	for _, op := range api.LoadDescription(t).Operations {
		// The export is below, the deletion in a test of its own: both leave something in the log.
		if !ofMembers(op) || op.ID == "getSpaceExport" || op.ID == "putSpaceDeletion" {
			continue
		}
		want, open := wayOut[op.ID]
		if !open {
			want = http.StatusNotFound
		}
		header := map[string]string{}
		if op.Method != http.MethodGet {
			header = a.writing()
		}
		if got := a.send(t, ada.client, w, op, w.space.Id, w.member, header); got.status != want {
			t.Errorf("%s by an owner: status %d, body %q, want %d", op.ID, got.status, got.body, want)
		}
	}
	if after := a.fingerprint(t); after != before {
		t.Error("requests to a suspended space changed something in the database")
	}
	// It is the same file as ever: an owner takes with them what is theirs to take.
	export := exported[openapi.SpaceExport](t, a, ada, spacePath(w.space, "/export"), "nacho-acme")
	if len(export.Members) == 0 || len(export.Conversations) == 0 {
		t.Errorf("the export of a suspended space holds %d members and %d conversations", len(export.Members), len(export.Conversations))
	}

	// Everybody still has it in the list, so that nobody wonders where it is; only an owner reads why.
	for _, who := range []*person{ada, max, cy, gil} {
		listed := a.spaces(t, who)
		if len(listed) != 1 || listed[0].Suspension == nil || listed[0].Suspension.SuspendedAt.IsZero() {
			t.Errorf("the list of %s = %+v", who.name, listed)
			continue
		}
		if reads := listed[0].Suspension.Reason != nil; reads != (who == ada) {
			t.Errorf("%s reads the reason: %t", who.name, reads)
		}
	}

	// And back: what was closed is open, with everything that was in it.
	a.unsuspend(t, root, w.space)
	if got := a.call(t, root, http.MethodDelete, adminSpacePath(w.space, "/suspension"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a suspension that is lifted already: status %d, body %q", got.status, got.body)
	}
	for _, who := range []*person{ada, max, cy} {
		if got := a.history(t, who, w.space, w.channel.Id, ""); len(got) == 0 {
			t.Errorf("%s finds the channel empty after the suspension", who.name)
		}
		if listed := a.spaces(t, who); len(listed) != 1 || listed[0].Suspension != nil {
			t.Errorf("the list of %s after the suspension = %+v", who.name, listed)
		}
	}
	a.postHook(t, hook.Url, "back again")
	if got := a.botSays(t, w.botSecret, w.space, w.channel.Id, "me too"); got.status != http.StatusCreated {
		t.Errorf("the bot after the suspension: status %d, body %q", got.status, got.body)
	}
	into[openapi.InvitationAcceptance](t, a.acceptAsAccount(t, invited, invitation.Id), http.StatusCreated)
}

// An owner deletes a suspended space, and can take that back; it stays suspended then.
func TestAnOwnerDeletesASuspendedSpace(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	ada, cy := a.person(t, "ada"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, cy, "admin")
	a.suspend(t, root, acme, "reported")
	deletion := spacePath(acme, "/deletion")

	into[openapi.SpaceDeletion](t, a.call(t, ada, http.MethodPut, deletion, object{"slug": "acme"}), http.StatusCreated)
	if got := a.spaces(t, cy); len(got) != 0 {
		t.Errorf("a deleted space is in the list of a member who is no owner: %v", slugs(got))
	}
	if got := a.spaces(t, ada); len(got) != 1 || got[0].Deletion == nil || got[0].Suspension == nil {
		t.Errorf("the owner's list = %+v", got)
	}
	if got := a.call(t, ada, http.MethodDelete, deletion, nil); got.status != http.StatusNoContent {
		t.Fatalf("restore: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, cy, http.MethodGet, spacePath(acme), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a member gets into a space that is restored and still suspended: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Space](t, a.call(t, ada, http.MethodGet, spacePath(acme), nil), http.StatusOK); got.Suspension == nil || got.Deletion != nil {
		t.Errorf("the restored space = %+v", got)
	}
}

// Every step of a platform admin is in the log of the installation with their name, and what they did to a space is in
// its own log without it. Reading the list is no step. Asking again for what is done already changes nothing, but the
// answer names the owners: that is a look at the space.
func TestTheStepsOfAPlatformAdminAreInTheLog(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	a.startWorker(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")

	into[openapi.PlatformSpaceList](t, a.call(t, root, http.MethodGet, adminSpaces, nil), http.StatusOK)
	into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodGet, adminSpacePath(acme), nil), http.StatusOK)
	first := a.suspend(t, root, acme, "reported")
	a.suspend(t, root, acme, "reported")
	// Another reason changes the reason, not since when.
	again := a.suspend(t, root, acme, "reported twice")
	if !again.Space.Suspension.SuspendedAt.Equal(first.Space.Suspension.SuspendedAt) || *again.Space.Suspension.Reason != "reported twice" {
		t.Errorf("the suspension with another reason = %+v, the first was %+v", again.Space.Suspension, first.Space.Suspension)
	}
	a.unsuspend(t, root, acme)
	deletion := adminSpacePath(acme, "/deletion")
	if got := a.call(t, root, http.MethodPut, deletion, object{"slug": "acme-typo"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"slug: invalid"}) {
		t.Errorf("deletion confirmed with another address: status %d, body %q", got.status, got.body)
	}
	deleted := into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodPut, deletion, object{"slug": "acme"}), http.StatusOK)
	if grace := deleted.Space.Deletion.PurgeAt.Sub(deleted.Space.Deletion.DeletedAt); grace != 30*24*time.Hour {
		t.Errorf("the owners have %v to take the deletion back, want 30 days", grace)
	}
	into[openapi.PlatformSpaceDetail](t, a.call(t, root, http.MethodPut, deletion, object{"slug": "acme"}), http.StatusOK)
	found, missing := a.lookUp(t, root, ada.email), a.lookUp(t, root, "nobody@example.com")
	if !found.Exists || found.Spaces != 0 || found.LastSignedInAt == nil || time.Since(*found.LastSignedInAt) > time.Hour {
		t.Errorf("the account of ada = %+v", found)
	}
	if missing.Exists || missing.Spaces != 0 || missing.LastSignedInAt != nil {
		t.Errorf("an account that does not exist = %+v", missing)
	}

	var got []string
	for _, entry := range a.platformLog(t) {
		if entry.actor != root.id {
			t.Errorf("the entry %s names the account %s, want that of the platform admin", entry.action, entry.actor)
		}
		switch entry.targetType {
		case audit.TargetSpace:
			if entry.target == nil || *entry.target != acme.Id {
				t.Errorf("the entry %s is about the space %v", entry.action, entry.target)
			}
		case audit.TargetAccount:
			if known := strings.Contains(entry.data, "true"); known != (entry.target != nil) || (known && *entry.target != ada.id) {
				t.Errorf("the entry %s is about the account %v: %s", entry.action, entry.target, entry.data)
			}
		}
		if strings.Contains(entry.data, "@") {
			t.Errorf("the entry %s holds an address: %s", entry.action, entry.data)
		}
		got = append(got, entry.action+" "+entry.data)
	}
	want := []string{
		`space.viewed {}`, `space.suspended {"reason": "reported"}`, `space.viewed {}`, `space.suspended {"reason": "reported twice"}`,
		`space.unsuspended {}`, `space.deleted {}`, `space.viewed {}`, `account.looked_up {"found": true}`, `account.looked_up {"found": false}`,
	}
	if !slices.Equal(got, want) {
		t.Errorf("the log of the platform admins:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	// The owners are told of the deletion, by the operator.
	notice := a.mails(t, ada.email, 1)[0]
	if !strings.Contains(notice.Subject, "Acme") || !strings.Contains(notice.Body, "operator") || strings.Contains(notice.Body, "Root") {
		t.Errorf("notice about the deletion:\n%s\n%s", notice.Subject, notice.Body)
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Fatalf("an owner takes back the deletion of a platform admin: status %d, body %q", got.status, got.body)
	}
	entries := a.auditLog(t, ada, acme, "")
	var inSpace []string
	for _, event := range entries.Items {
		if event.Actor != nil {
			continue
		}
		if by, _ := event.Data["byOperator"].(bool); !by || len(event.Data) != 1 {
			t.Errorf("the entry %s of the space carries %v, want that it was the operator and nothing else", event.Action, event.Data)
		}
		inSpace = append(inSpace, string(event.Action))
	}
	if want := []string{audit.SpaceDeleted, audit.SpaceUnsuspended, audit.SpaceSuspended}; !slices.Equal(inSpace, want) {
		t.Errorf("the log of the space names without who did it %v, want %v", inSpace, want)
	}
}

// What was signed in how often and when is known for as long as somebody can use it, and an address is compared the way
// the sign-in does.
func TestAPlatformAdminLooksUpAnAccount(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, globex := a.space(t, ada, "acme"), a.space(t, bob, "globex")
	a.join(t, bob, globex, ada, "member")
	if got := a.lookUp(t, root, "  ADA@Example.com "); !got.Exists || got.Spaces != 2 {
		t.Errorf("the account of ada = %+v, want one in two spaces", got)
	}
	// A space that is suspended counts, as it does for the person; one they left does not.
	a.suspend(t, root, acme, "reported")
	if got := a.lookUp(t, root, ada.email); got.Spaces != 2 {
		t.Errorf("with a suspended space ada is in %d, want 2", got.Spaces)
	}
	a.sql(t, "update memberships set status = 'deactivated' where space_id = $1 and account_id = $2", globex.Id, ada.id)
	if got := a.lookUp(t, root, ada.email); got.Spaces != 1 {
		t.Errorf("after leaving one ada is in %d, want 1", got.Spaces)
	}
	a.sql(t, "delete from sessions where account_id = $1", ada.id)
	a.sql(t, "delete from account_browsers where account_id = $1", ada.id)
	if got := a.lookUp(t, root, ada.email); !got.Exists || got.LastSignedInAt != nil {
		t.Errorf("the account of somebody signed in nowhere = %+v", got)
	}
	for _, address := range []string{"", "ada", "ada@"} {
		if got := a.call(t, root, http.MethodPost, adminLookups, object{"email": address}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("the address %q: status %d, body %q", address, got.status, got.body)
		}
	}
}

// Whoever is in a space that is suspended hears so where they are, and hears nothing of it any more: only the connections
// of an owner still listen. Afterwards all of them do again, without connecting anew (docs/specification.md 5.8).
func TestASuspendedSpaceIsSilent(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	a.startWorker(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	l := a.startRealtime(t)
	bot := a.bot(t, ada, acme, "Deploy")
	a.addTo(t, ada, acme, general.Id, bot.Id)
	token := a.token(t, ada, acme, bot.Id, "messages:read").Secret
	adaTab, bobTab, eveTab, botTab := l.open(t, ada), l.open(t, bob), l.open(t, eve), l.openBot(t, token)
	all := []*tab{adaTab, bobTab, eveTab}
	told := func(jobs int) {
		t.Helper()
		eventually(t, "the job is done", func() bool {
			states := a.jobs(t, "space_restore_notify")
			return len(states) == jobs && !slices.ContainsFunc(states, func(state string) bool { return state != "completed" })
		})
	}

	a.suspend(t, root, acme, "reported")
	adaTab.hears(t, "space.changed", "memberships.changed")
	bobTab.hears(t, "space.changed", "memberships.changed")
	botTab.ends(t, "space.changed")
	told(1)
	l.quiet(t, all...)

	// Another reason: only who reads it hears of it.
	a.suspend(t, root, acme, "reported twice")
	adaTab.hears(t, "space.changed")
	l.quiet(t, all...)

	// An owner's connection follows the space all the while, but not its conversations: a browser that heard of the opening
	// before the connection has looked anew would load the space and miss what is written in between.
	a.unsuspend(t, root, acme)
	adaTab.hears(t, "memberships.changed")
	bobTab.hears(t, "memberships.changed")
	told(2)
	l.quiet(t, all...)
	botTab = l.openBot(t, token)
	a.say(t, ada, acme, general.Id, "we are back")
	adaTab.hears(t, "message.created")
	bobTab.hears(t, "message.created")
	botTab.hears(t, "message.created")
	l.quiet(t, all...)

	// Deleted while it is suspended, it goes from the lists of all who still see it there.
	a.suspend(t, root, acme, "reported again")
	adaTab.hears(t, "space.changed", "memberships.changed")
	bobTab.hears(t, "space.changed", "memberships.changed")
	told(3)
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": acme.Slug}); got.status != http.StatusCreated {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	adaTab.hears(t, "space.changed", "memberships.changed")
	bobTab.hears(t, "memberships.changed")
	told(4)
	l.quiet(t, all...)
}

// A guest whose end date comes while their space is being suspended keeps it for afterwards: the job looks at the space
// again once it holds it.
func TestTheEndDateOfAGuestWaitsForASpaceThatIsSuspendedMeanwhile(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, gil := a.person(t, "ada"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	guest := a.guest(t, ada, acme, gil, a.channel(t, ada, acme, "lobby", nil).Id)
	a.sql(t, "update memberships set guest_until = now() - interval '1 hour' where id = $1", guest.Id)

	holder := a.database.Owner(t)
	tx, err := holder.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), suspendInTheDatabase, acme.Id); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.expireGuests(t)
	}()
	a.blockedBy(t, holder)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	<-done
	active := func() int {
		return a.count(t, "select count(*) from memberships where id = $1 and status = 'active'", guest.Id)
	}
	if active() != 1 {
		t.Error("the end date of a guest came true in a suspended space")
	}
	a.expireGuests(t)
	if active() != 1 {
		t.Error("the end date of a guest came true in a space that was suspended already")
	}
	a.sql(t, openInTheDatabase, acme.Id)
	a.expireGuests(t)
	if active() != 0 {
		t.Error("the end date did not come true once the space was open again")
	}
}

// What falls due while a space is suspended does not happen, and is not made up for.
func TestNothingGoesOutOfASuspendedSpace(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	scheduled := a.schedule(t, ada, acme, general.Id, object{"body": "good morning"})

	a.suspend(t, root, acme, "reported")
	a.due(t)
	eventually(t, "the job of the scheduled message is done", func() bool {
		return slices.Equal(a.jobs(t, "scheduled_message_send"), []string{"completed"})
	})
	a.unsuspend(t, root, acme)
	if got := a.history(t, bob, acme, general.Id, ""); slices.ContainsFunc(got, func(m openapi.Message) bool { return m.Body == "good morning" }) {
		t.Error("a scheduled message was sent in a suspended space")
	}
	listed := a.scheduledOf(t, ada, acme)
	if len(listed) != 1 || listed[0].Id != scheduled.Id || listed[0].State != openapi.Failed ||
		listed[0].Failure == nil || *listed[0].Failure != openapi.ScheduledMessageFailureSpaceSuspended {
		t.Errorf("the scheduled messages after the suspension = %+v, want the one that failed because of it", listed)
	}
}

// The operations of the platform admins have a class of their own, and nobody else gets as far as that.
func TestTheAdministrationIsBraked(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.Administration: {Burst: 2, Every: time.Hour}}, nil))
	for range 3 {
		if got := a.call(t, ada, http.MethodGet, adminSpaces, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("ada asks for the spaces: status %d, body %q", got.status, got.body)
		}
	}
	into[openapi.PlatformSpaceList](t, a.call(t, root, http.MethodGet, adminSpaces, nil), http.StatusOK)
	a.lookUp(t, root, ada.email)
	if got := a.call(t, root, http.MethodPut, adminSpacePath(acme, "/suspension"), object{"reason": "one too many"}); !got.failed(t, http.StatusTooManyRequests, "rate_limited") || got.header.Get("Retry-After") == "" {
		t.Errorf("the third request: status %d, body %q", got.status, got.body)
	}
}

// Worker removes from the log of the platform admins what is older than 400 days, and nothing else.
func TestTheLogOfThePlatformAdminsIsKeptFor400Days(t *testing.T) {
	t.Parallel()
	a, root := administered(t)
	acme := a.space(t, a.person(t, "ada"), "acme")
	a.suspend(t, root, acme, "reported")
	a.unsuspend(t, root, acme)
	a.sql(t, "update platform_audit_events set created_at = now() - interval '401 days' where action = 'space.suspended'")
	a.sql(t, "update platform_audit_events set created_at = now() - interval '399 days' where action = 'space.unsuspended'")
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	if err := spaces.NewPlatformAuditCleanupWorker(tenants).Work(context.Background(), &river.Job[spaces.PlatformAuditCleanupArgs]{}); err != nil {
		t.Fatalf("clean up: %v", err)
	}
	if got := a.platformLog(t); len(got) != 1 || got[0].action != audit.PlatformSpaceUnsuspended {
		t.Errorf("the log after the clean-up = %+v", got)
	}
}
