//go:build integration

package api_test

import (
	"net/http"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// Off until an owner switches them on: an admin changes every other setting, not this one. What the setting decides about
// a message is tested in internal/chat.
func TestOnlyAnOwnerSwitchesFormulas(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.space(t, eve, "globex")
	member := a.join(t, ada, acme, bob, "member")
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member.Id), object{"role": "admin"}); got.status != http.StatusOK {
		t.Fatalf("role: %d %s", got.status, got.body)
	}
	current := func() openapi.Space {
		t.Helper()
		return into[openapi.Space](t, a.call(t, bob, http.MethodGet, spacePath(acme), nil), http.StatusOK)
	}
	change := func(who *person, settings object) answer {
		t.Helper()
		return a.call(t, who, http.MethodPatch, spacePath(acme), object{"settings": settings}, ifMatch(current().Etag))
	}
	if current().Settings.Formulas {
		t.Fatal("a new Space has them")
	}
	if got := change(bob, object{"formulas": true, "membersMayInvite": true}); !got.failed(t, http.StatusForbidden, "forbidden") || current().Settings.Formulas {
		t.Errorf("an admin switches them on: %d %s", got.status, got.body)
	}
	if got := change(eve, object{"formulas": true}); !got.failed(t, http.StatusNotFound, "not_found") || current().Settings.Formulas {
		t.Errorf("somebody of another Space switches them on: %d %s", got.status, got.body)
	}
	if got := change(ada, object{"formulas": true}); got.status != http.StatusOK || !current().Settings.Formulas {
		t.Fatalf("an owner switches them on: %d %s", got.status, got.body)
	}
	changed := entry(t, a.allAuditEvents(t, ada, acme, "", 100), "space.updated")
	if fields, ok := changed.Data["changed"].([]any); !ok || len(fields) != 1 || fields[0] != "settings.formulas" {
		t.Errorf("audit log: %+v", changed)
	}
	// What an admin sends along without changing it is no change.
	if got := change(bob, object{"formulas": true, "membersMayInvite": true}); got.status != http.StatusOK || !current().Settings.Formulas {
		t.Errorf("an admin changes another setting: %d %s", got.status, got.body)
	}
	if got := change(bob, object{"formulas": false}); !got.failed(t, http.StatusForbidden, "forbidden") || !current().Settings.Formulas {
		t.Errorf("an admin switches them off: %d %s", got.status, got.body)
	}
	if got := change(ada, object{"formulas": false}); got.status != http.StatusOK || current().Settings.Formulas {
		t.Errorf("an owner switches them off: %d %s", got.status, got.body)
	}
}
