//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/slack/slacktest"
)

func importPath(space openapi.Space, id uuid.UUID, rest ...string) string {
	path := spacePath(space, "/imports/", id.String())
	for _, part := range rest {
		path += part
	}
	return path
}

// archive announces the archive of a workspace of that size.
func (a *app) archive(t *testing.T, who *person, space openapi.Space, size int) openapi.SpaceImportUpload {
	t.Helper()
	got := a.call(t, who, http.MethodPost, spacePath(space, "/imports"), object{"name": "export.zip", "size": size})
	announced := into[openapi.SpaceImportUpload](t, got, http.StatusCreated)
	if location := got.header.Get("Location"); location != importPath(space, announced.Import.Id) {
		t.Errorf("Location = %q, want the route of the import", location)
	}
	return announced
}

// What the import does is tested in internal/imports; here is the way of an owner through its routes, and who is turned
// away on each of them.
func TestTheRoutesOfAnImport(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, amy, mia, gus := a.person(t, "ada"), a.person(t, "amy"), a.person(t, "mia"), a.person(t, "gus")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	a.join(t, ada, acme, amy, "admin")
	a.join(t, ada, acme, mia, "member")
	guest := a.join(t, ada, acme, gus, "member")
	into[openapi.Member](t, a.call(t, ada, http.MethodPatch, memberPath(acme, guest.Id), object{"role": "guest"}), http.StatusOK)
	bot := a.bot(t, ada, acme, "Deploy")
	token := a.token(t, ada, acme, bot.Id, allScopes...)

	content := slacktest.Pack(t, slacktest.Files(t))
	announced := a.archive(t, ada, acme, len(content))
	if status := a.put(t, announced.Upload, content); status != http.StatusOK {
		t.Fatalf("upload: status %d", status)
	}
	id := announced.Import.Id
	selection := object{"channels": []object{{"id": "C0IDEAS", "name": "ideas"}}}
	routes := []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "", nil},
		{http.MethodGet, "/channels", nil},
		{http.MethodGet, "/people", nil},
		{http.MethodPut, "/completion", nil},
		{http.MethodPut, "/selection", selection},
		{http.MethodPut, "/cancellation", nil},
	}
	for _, route := range routes {
		for name, who := range map[string]*person{"an admin": amy, "a member": mia, "a guest": gus} {
			if got := a.call(t, who, route.method, importPath(acme, id, route.path), route.body); !got.failed(t, http.StatusForbidden, "forbidden") {
				t.Errorf("%s: %s %s = %d %s", name, route.method, route.path, got.status, got.body)
			}
		}
		if got := a.asBot(t, token.Secret, route.method, importPath(acme, id, route.path), route.body); got.status != http.StatusForbidden {
			t.Errorf("a bot: %s %s = %d %s", route.method, route.path, got.status, got.body)
		}
		// Through a space it does not belong to, the import does not exist, whoever owns both.
		if got := a.call(t, ada, route.method, importPath(globex, id, route.path), route.body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("another space: %s %s = %d %s", route.method, route.path, got.status, got.body)
		}
	}
	for name, who := range map[string]*person{"an admin": amy, "a member": mia, "a guest": gus} {
		if got := a.call(t, who, http.MethodGet, spacePath(acme, "/imports"), nil); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: list = %d %s", name, got.status, got.body)
		}
		if got := a.call(t, who, http.MethodPost, spacePath(acme, "/imports"), object{"name": "x.zip", "size": 5}); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s: create = %d %s", name, got.status, got.body)
		}
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/imports"), object{"name": "x.zip", "size": 5}); !got.failed(t, http.StatusConflict, "import_running") {
		t.Errorf("a second import = %d %s", got.status, got.body)
	}
	if list := into[openapi.SpaceImportList](t, a.call(t, ada, http.MethodGet, spacePath(globex, "/imports"), nil), http.StatusOK); len(list.Items) != 0 {
		t.Errorf("another space lists %+v", list.Items)
	}

	// The owner goes through all of it.
	reach := func(status openapi.SpaceImportStatus) openapi.SpaceImport {
		t.Helper()
		var current openapi.SpaceImport
		eventually(t, "the import to be "+string(status), func() bool {
			current = into[openapi.SpaceImport](t, a.call(t, ada, http.MethodGet, importPath(acme, id), nil), http.StatusOK)
			return current.Status == status
		})
		return current
	}
	// The largest choice there can be is read as well, and only the state of the import is in its way.
	largest := make([]object, chat.MaxChannelsPerSpace)
	for i := range largest {
		largest[i] = object{"id": fmt.Sprintf("C%063d", i), "name": strings.Repeat("ж", chat.MaxChannelNameLength-4) + fmt.Sprintf("%04d", i)}
	}
	for _, choice := range []object{selection, {"channels": largest}} {
		if got := a.call(t, ada, http.MethodPut, importPath(acme, id, "/selection"), choice); !got.failed(t, http.StatusConflict, "import_moved_on") {
			t.Errorf("chosen before the archive was read = %d %s", got.status, got.body)
		}
	}
	into[openapi.SpaceImport](t, a.call(t, ada, http.MethodPut, importPath(acme, id, "/completion"), nil), http.StatusOK)
	reach(openapi.SpaceImportReady)
	channels := into[openapi.ImportChannelList](t, a.call(t, ada, http.MethodGet, importPath(acme, id, "/channels?limit=2"), nil), http.StatusOK)
	if len(channels.Items) != 2 || channels.NextCursor == nil {
		t.Fatalf("channels = %+v", channels)
	}
	rest := into[openapi.ImportChannelList](t, a.call(t, ada, http.MethodGet, importPath(acme, id, "/channels?limit=2&cursor=", *channels.NextCursor), nil), http.StatusOK)
	if len(rest.Items) != 1 || rest.NextCursor != nil || rest.Items[0].Id == channels.Items[1].Id {
		t.Errorf("the rest of the channels = %+v", rest)
	}
	people := into[openapi.ImportPersonList](t, a.call(t, ada, http.MethodGet, importPath(acme, id, "/people?limit=5"), nil), http.StatusOK)
	if len(people.Items) != 5 || people.NextCursor == nil {
		t.Fatalf("people = %+v", people)
	}
	if more := into[openapi.ImportPersonList](t, a.call(t, ada, http.MethodGet, importPath(acme, id, "/people?cursor=", *people.NextCursor), nil), http.StatusOK); len(more.Items) != 1 || more.NextCursor != nil {
		t.Errorf("the rest of the people = %+v", more)
	}
	into[openapi.SpaceImport](t, a.call(t, ada, http.MethodPut, importPath(acme, id, "/selection"), selection), http.StatusOK)
	reach(openapi.SpaceImportDone)
	if list := into[openapi.SpaceImportList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/imports"), nil), http.StatusOK); len(list.Items) != 1 || list.Items[0].Id != id {
		t.Errorf("list = %+v", list)
	}
	log := into[openapi.AuditEventList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/audit-events?action=import.finished"), nil), http.StatusOK)
	if len(log.Items) != 1 || log.Items[0].Data["messages"] != float64(3) {
		t.Errorf("audit log = %+v", log.Items)
	}
}
