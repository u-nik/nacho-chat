//go:build integration

package api_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

func settingPath(key string) string {
	return "/api/v1/account/client-settings/" + key
}

// putSetting sends body as it is, so that what the server makes of its spaces shows.
func (a *app) putSetting(t *testing.T, who *person, key, body string, extra ...map[string]string) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/json"
	for _, more := range extra {
		for name, value := range more {
			header[name] = value
		}
	}
	return a.request(t, who.client, http.MethodPut, settingPath(key), header, strings.NewReader(body))
}

func (a *app) setting(t *testing.T, who *person, key string) openapi.ClientSetting {
	t.Helper()
	return into[openapi.ClientSetting](t, a.call(t, who, http.MethodGet, settingPath(key), nil), http.StatusOK)
}

// The first value of a key comes without If-Match, every later one with the ETag that was read: two devices that
// change the shortcuts at once do not overwrite each other unseen. The value comes back as it was sent, only without
// spaces.
func TestAClientSettingIsKeptWithItsVersion(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")

	empty := a.setting(t, ada, "hotkeys-mac")
	if string(empty.Value) != "null" || empty.Etag != nil || empty.UpdatedAt != nil || empty.Key != "hotkeys-mac" {
		t.Fatalf("a key without a value = %+v, want value null without etag", empty)
	}
	if got := a.putSetting(t, ada, "hotkeys-mac", `{"value": {"a": 1}}`, ifMatch(`"1"`)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("If-Match on a key without a value: status %d, body %q", got.status, got.body)
	}

	created := a.putSetting(t, ada, "hotkeys-mac", `{"value": { "threads.open" : [ "G", "T" ], "search.open": null }}`)
	first := into[openapi.ClientSetting](t, created, http.StatusOK)
	if first.Etag == nil || created.header.Get("ETag") != *first.Etag || *first.Etag != `"1"` || first.UpdatedAt == nil {
		t.Fatalf("first value = %+v with ETag header %q", first, created.header.Get("ETag"))
	}
	// Stored without spaces, in the order it came: the server does not read it.
	const stored = `{"threads.open":["G","T"],"search.open":null}`
	if string(first.Value) != stored {
		t.Errorf("value = %s, want %s", first.Value, stored)
	}
	if read := a.setting(t, ada, "hotkeys-mac"); string(read.Value) != stored || read.Etag == nil || *read.Etag != *first.Etag {
		t.Errorf("read back = %+v", read)
	}

	if got := a.putSetting(t, ada, "hotkeys-mac", `{"value": {}}`); !got.failed(t, http.StatusPreconditionRequired, "precondition_required") {
		t.Errorf("a second first value: status %d, body %q", got.status, got.body)
	}
	changed := into[openapi.ClientSetting](t, a.putSetting(t, ada, "hotkeys-mac", `{"value": {"threads.open": "Mod+Shift+T"}}`, ifMatch(*first.Etag)), http.StatusOK)
	if changed.Etag == nil || *changed.Etag != `"2"` || string(changed.Value) != `{"threads.open":"Mod+Shift+T"}` || changed.UpdatedAt == nil {
		t.Fatalf("changed = %+v", changed)
	}
	// A change that changes nothing keeps the version and the time, also with other spaces: another device that read
	// the version can still write with it. An outdated version stays outdated.
	same := a.putSetting(t, ada, "hotkeys-mac", `{"value": { "threads.open" : "Mod+Shift+T" }}`, ifMatch(*changed.Etag))
	kept := into[openapi.ClientSetting](t, same, http.StatusOK)
	if kept.Etag == nil || *kept.Etag != *changed.Etag || same.header.Get("ETag") != *changed.Etag ||
		kept.UpdatedAt == nil || !kept.UpdatedAt.Equal(*changed.UpdatedAt) || string(kept.Value) != `{"threads.open":"Mod+Shift+T"}` {
		t.Fatalf("an unchanged value = %+v with ETag header %q, want it as %+v", kept, same.header.Get("ETag"), changed)
	}
	if got := a.putSetting(t, ada, "hotkeys-mac", `{"value": {"threads.open": "Mod+Shift+T"}}`, ifMatch(*first.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("an unchanged value with an outdated version: status %d, body %q", got.status, got.body)
	}
	for _, stale := range []string{*first.Etag, `"3"`, "*", "nonsense"} {
		if got := a.putSetting(t, ada, "hotkeys-mac", `{"value": {}}`, ifMatch(stale)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
			t.Errorf("If-Match %s: status %d, body %q", stale, got.status, got.body)
		}
	}
	if read := a.setting(t, ada, "hotkeys-mac"); string(read.Value) != `{"threads.open":"Mod+Shift+T"}` {
		t.Errorf("refused changes changed the value to %s", read.Value)
	}
	// Any JSON value, null included; the other key is a key of its own.
	if other := into[openapi.ClientSetting](t, a.putSetting(t, ada, "hotkeys-other", `{"value": null}`), http.StatusOK); string(other.Value) != "null" || other.Etag == nil {
		t.Errorf("null as a value = %+v", other)
	}
	if read := a.setting(t, ada, "hotkeys-mac"); string(read.Value) != `{"threads.open":"Mod+Shift+T"}` {
		t.Errorf("another key changed this one to %s", read.Value)
	}
	// The version the unchanged value kept is the one the next change names.
	next := into[openapi.ClientSetting](t, a.putSetting(t, ada, "hotkeys-mac", `{"value": {"threads.open": "Mod+Shift+Y"}}`, ifMatch(*kept.Etag)), http.StatusOK)
	if next.Etag == nil || *next.Etag != `"3"` || string(next.Value) != `{"threads.open":"Mod+Shift+Y"}` {
		t.Errorf("the change after an unchanged value = %+v", next)
	}
}

// A value is at most clientSettingBytes once written without spaces; an account keeps at most clientSettingsPerAccount
// keys; a key has the form of the description.
func TestClientSettingsHaveTheirLimits(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	// A string of n bytes in quotes is n+2 bytes of JSON.
	sized := func(bytes int) string { return `{"value": "` + strings.Repeat("x", bytes-2) + `"}` }

	if got := a.putSetting(t, ada, "full", sized(accounts.MaxClientSettingBytes)); got.status != http.StatusOK {
		t.Fatalf("a value of exactly the limit: status %d, body %q", got.status, got.body)
	}
	if got := a.putSetting(t, ada, "over", sized(accounts.MaxClientSettingBytes+1)); !got.failed(t, http.StatusBadRequest, "invalid_request") || !strings.Contains(string(got.body), `"too_long"`) || !strings.Contains(string(got.body), `"value"`) {
		t.Errorf("a value one byte over the limit: status %d, body %q", got.status, got.body)
	}
	// Spaces do not count: they are not stored. With them the value is over
	// the limit, without them well under it.
	value := `[` + strings.Repeat(" 1 ,", 5000) + ` 1 ]`
	if len(value) <= accounts.MaxClientSettingBytes {
		t.Fatalf("the spaced value has %d bytes, it has to be over the limit", len(value))
	}
	spaced := `{"value": ` + value + `}`
	if got := a.putSetting(t, ada, "spaced", spaced); got.status != http.StatusOK {
		t.Errorf("a value under the limit without its spaces: status %d, body %q", got.status, got.body)
	}
	// Bytes that are no UTF-8 pass the decoder; PostgreSQL would refuse them.
	if got := a.putSetting(t, ada, "broken", "{\"value\": \"\xff\"}"); !got.failed(t, http.StatusBadRequest, "invalid_request") || !strings.Contains(string(got.body), `"invalid"`) {
		t.Fatalf("a value that is no UTF-8: %d %s", got.status, got.body)
	}
	for name, body := range map[string]string{"no value": `{}`, "no object": `[1]`, "no JSON": `{"value": }`} {
		if got := a.putSetting(t, ada, "broken", body); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	for _, key := range []string{"Hotkeys", "1hotkeys", "hot_keys", "-hotkeys", "a" + strings.Repeat("b", 64), "hot%20keys"} {
		if got := a.call(t, ada, http.MethodGet, settingPath(key), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("GET of key %q: status %d, body %q", key, got.status, got.body)
		}
		if got := a.putSetting(t, ada, key, `{"value": 1}`); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("PUT of key %q: status %d, body %q", key, got.status, got.body)
		}
	}
	if got := a.putSetting(t, ada, "a"+strings.Repeat("b", 63), `{"value": 1}`); got.status != http.StatusOK {
		t.Errorf("a key of 64 characters: status %d, body %q", got.status, got.body)
	}

	for i := a.count(t, "select count(*) from client_settings where account_id = $1", ada.id); i < accounts.MaxClientSettingsPerAccount; i++ {
		if got := a.putSetting(t, ada, fmt.Sprintf("key-%d", i), `{"value": 1}`); got.status != http.StatusOK {
			t.Fatalf("key %d: status %d, body %q", i, got.status, got.body)
		}
	}
	if got := a.putSetting(t, ada, "one-more", `{"value": 1}`); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
		t.Errorf("a key beyond the limit: status %d, body %q", got.status, got.body)
	}
	// A key that is stored still changes, and asking for a key never stored still answers.
	if got := a.putSetting(t, ada, "full", `{"value": 2}`, ifMatch(`"1"`)); got.status != http.StatusOK {
		t.Errorf("changing a key at the limit: status %d, body %q", got.status, got.body)
	}
	if read := a.setting(t, ada, "one-more"); string(read.Value) != "null" {
		t.Errorf("a key beyond the limit was stored: %s", read.Value)
	}
	if n := a.count(t, "select count(*) from client_settings where account_id = $1", ada.id); n != accounts.MaxClientSettingsPerAccount {
		t.Errorf("%d keys stored, want %d", n, accounts.MaxClientSettingsPerAccount)
	}
}

// What one account keeps is nobody else's: another account asks for the same key and gets its own, and the limit
// counts per account. The access request carries the account's settings.
func TestClientSettingsBelongToTheirAccount(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")

	adas := into[openapi.ClientSetting](t, a.putSetting(t, ada, "hotkeys-other", `{"value": {"threads.open": ["G", "T"]}}`), http.StatusOK)
	if read := a.setting(t, bob, "hotkeys-other"); string(read.Value) != "null" || read.Etag != nil {
		t.Errorf("Bob reads %+v under Ada's key", read)
	}
	if got := a.putSetting(t, bob, "hotkeys-other", `{"value": {}}`, ifMatch(*adas.Etag)); !got.failed(t, http.StatusPreconditionFailed, "precondition_failed") {
		t.Errorf("Bob changes with Ada's ETag: status %d, body %q", got.status, got.body)
	}
	bobs := into[openapi.ClientSetting](t, a.putSetting(t, bob, "hotkeys-other", `{"value": {"search.open": null}}`), http.StatusOK)
	if bobs.Etag == nil || *bobs.Etag != `"1"` {
		t.Errorf("Bob's first value = %+v", bobs)
	}
	if read := a.setting(t, ada, "hotkeys-other"); string(read.Value) != `{"threads.open":["G","T"]}` || *read.Etag != `"1"` {
		t.Errorf("Ada's value after Bob's = %+v", read)
	}
	for i := 1; i < accounts.MaxClientSettingsPerAccount; i++ {
		if got := a.putSetting(t, ada, fmt.Sprintf("key-%d", i), `{"value": 1}`); got.status != http.StatusOK {
			t.Fatalf("Ada's key %d: status %d, body %q", i, got.status, got.body)
		}
	}
	if got := a.putSetting(t, bob, "another", `{"value": 1}`); got.status != http.StatusOK {
		t.Errorf("Ada's keys count toward Bob's limit: status %d, body %q", got.status, got.body)
	}

	export := exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if len(export.ClientSettings) != 2 || export.ClientSettings[0].Key != "another" || export.ClientSettings[1].Key != "hotkeys-other" ||
		string(export.ClientSettings[1].Value) != `{"search.open":null}` || export.ClientSettings[1].UpdatedAt.IsZero() {
		t.Errorf("Bob's export carries the settings %+v", export.ClientSettings)
	}
}
