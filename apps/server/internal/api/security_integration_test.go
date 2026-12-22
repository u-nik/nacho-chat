//go:build integration

package api_test

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// The account's security in the settings (docs/specification.md 5.3, phase 3) through HTTP.

var confirmLink = regexp.MustCompile(`https://\S+/confirm-email#([A-Za-z0-9_-]{43})`)

// totpNow is the one-time code of a base32 secret now (RFC 6238 with HMAC-SHA1, six digits, thirty seconds).
func totpNow(t *testing.T, secret string) string {
	t.Helper()
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatal(err)
	}
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(time.Now().Unix()/30))
	mac := hmac.New(sha1.New, key)
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := binary.BigEndian.Uint32(sum[offset:offset+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", value%1_000_000)
}

// registered registers an address through the pages' routes and returns the browser signed in.
func (a *app) registered(t *testing.T, address, password string, mailsBefore int) *http.Client {
	t.Helper()
	browser := a.browser(t)
	if answer := a.postBefore(t, browser, "/auth/registrations", map[string]string{"email": address, "captcha": ""}); answer.status != http.StatusAccepted {
		t.Fatalf("registration: %d %s", answer.status, answer.body)
	}
	set := a.postBefore(t, browser, "/auth/passwords", map[string]string{"token": a.secretIn(t, address, mailsBefore+1), "password": password})
	if set.status != http.StatusOK {
		t.Fatalf("password: %d %s", set.status, set.body)
	}
	return browser
}

func (a *app) sendJSON(t *testing.T, client *http.Client, method, path string, body any) answer {
	t.Helper()
	header := a.writing()
	header["Content-Type"] = "application/json"
	return a.request(t, client, method, path, header, jsonBody(t, body))
}

type securityState struct {
	EmailConfirmedAt time.Time `json:"emailConfirmedAt"`
	Password         *struct {
		ChangedAt time.Time `json:"changedAt"`
	} `json:"password"`
	OneTimeCodes *struct {
		Since             time.Time `json:"since"`
		RecoveryCodesLeft int       `json:"recoveryCodesLeft"`
	} `json:"oneTimeCodes"`
	Providers []json.RawMessage `json:"providers"`
}

func (a *app) security(t *testing.T, client *http.Client) securityState {
	t.Helper()
	answer := a.do(t, client, http.MethodGet, "/api/v1/account/security", nil)
	var state securityState
	if answer.status != http.StatusOK || json.Unmarshal(answer.body, &state) != nil {
		t.Fatalf("security: %d %s", answer.status, answer.body)
	}
	return state
}

func TestAccountSecurityThroughHTTP(t *testing.T) {
	a := newBuiltInApp(t, installation.Settings{})
	a.startWorker(t)
	browser := a.registered(t, "grace@example.com", "correct horse battery", 0)
	other := a.browser(t)
	if answer := a.postBefore(t, other, "/auth/sign-ins", map[string]string{"email": "grace@example.com", "password": "correct horse battery"}); answer.status != http.StatusOK {
		t.Fatalf("sign-in on another device: %d %s", answer.status, answer.body)
	}

	state := a.security(t, browser)
	if state.Password == nil || state.OneTimeCodes != nil || state.Providers == nil || len(state.Providers) != 0 || state.EmailConfirmedAt.IsZero() {
		t.Errorf("security of a new account: %+v", state)
	}

	// The password: the current one confirms it, and the other device's session ends.
	if answer := a.sendJSON(t, browser, http.MethodPut, "/api/v1/account/password", map[string]string{"currentPassword": "wrong horse battery", "newPassword": "a new horse battery"}); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("a wrong current password: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodPut, "/api/v1/account/password", map[string]string{"currentPassword": "correct horse battery", "newPassword": "short"}); !answer.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(answer.fields(t), ",") != "newPassword: too_short" {
		t.Errorf("a short new password: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodPut, "/api/v1/account/password", map[string]string{"currentPassword": "correct horse battery", "newPassword": "a new horse battery"}); answer.status != http.StatusNoContent {
		t.Fatalf("password change: %d %s", answer.status, answer.body)
	}
	if answer := a.do(t, other, http.MethodGet, "/api/v1/account", nil); answer.status != http.StatusUnauthorized {
		t.Errorf("the other device after the change: %d", answer.status)
	}
	if answer := a.do(t, browser, http.MethodGet, "/api/v1/account", nil); answer.status != http.StatusOK {
		t.Errorf("this device after the change: %d", answer.status)
	}

	// One-time codes: a proposal, a code of the app, the recovery codes once.
	proposed := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/one-time-code-setups", map[string]string{})
	var setup struct {
		Secret     string `json:"secret"`
		URI        string `json:"uri"`
		SetupToken string `json:"setupToken"`
	}
	if proposed.status != http.StatusOK || json.Unmarshal(proposed.body, &setup) != nil || setup.Secret == "" || !strings.HasPrefix(setup.URI, "otpauth://totp/") {
		t.Fatalf("proposal: %d %s", proposed.status, proposed.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodPut, "/api/v1/account/one-time-codes", map[string]string{"setupToken": setup.SetupToken, "code": "000000", "password": "a new horse battery"}); !answer.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(answer.fields(t), ",") != "code: invalid" {
		t.Errorf("a wrong code: %d %s", answer.status, answer.body)
	}
	enabled := a.sendJSON(t, browser, http.MethodPut, "/api/v1/account/one-time-codes", map[string]string{"setupToken": setup.SetupToken, "code": totpNow(t, setup.Secret), "password": "a new horse battery"})
	var codes struct {
		RecoveryCodes []string `json:"recoveryCodes"`
	}
	if enabled.status != http.StatusOK || json.Unmarshal(enabled.body, &codes) != nil || len(codes.RecoveryCodes) != 10 {
		t.Fatalf("one-time codes on: %d %s", enabled.status, enabled.body)
	}
	if state := a.security(t, browser); state.OneTimeCodes == nil || state.OneTimeCodes.RecoveryCodesLeft != 10 {
		t.Errorf("security with one-time codes: %+v", state)
	}
	// The access request names the sign-in, without any secret.
	export := a.do(t, browser, http.MethodGet, "/api/v1/account/export", nil)
	var file openapi.AccountExport
	if export.status != http.StatusOK || json.Unmarshal(export.body, &file) != nil {
		t.Fatalf("export: %d", export.status)
	}
	if file.SignIn == nil || file.SignIn.PasswordChangedAt == nil || file.SignIn.OneTimeCodesSince == nil || file.SignIn.RecoveryCodesLeft != 10 || len(file.SignIn.Providers) != 0 {
		t.Errorf("the sign-in in the export: %+v", file.SignIn)
	}
	for _, secret := range append([]string{setup.Secret, "$argon2id$"}, codes.RecoveryCodes...) {
		if strings.Contains(string(export.body), secret) {
			t.Errorf("the export carries a secret: %s", secret)
		}
	}
	renewed := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/recovery-codes", map[string]string{"password": "a new horse battery"})
	if renewed.status != http.StatusOK || !strings.Contains(string(renewed.body), `"recoveryCodes":[`) {
		t.Errorf("new recovery codes: %d %s", renewed.status, renewed.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodDelete, "/api/v1/account/one-time-codes", map[string]string{"password": "wrong horse battery"}); !answer.failed(t, http.StatusUnauthorized, "invalid_credentials") {
		t.Errorf("turning off with a wrong password: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodDelete, "/api/v1/account/one-time-codes", map[string]string{"password": "a new horse battery"}); answer.status != http.StatusNoContent {
		t.Errorf("turning off: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/recovery-codes", map[string]string{"password": "a new horse battery"}); !answer.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("recovery codes without one-time codes: %d %s", answer.status, answer.body)
	}

	// The address: a link to the new one, confirmed in any browser.
	if answer := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/email-changes", map[string]string{"email": "Grace@example.com", "password": "a new horse battery"}); !answer.failed(t, http.StatusBadRequest, "invalid_request") || strings.Join(answer.fields(t), ",") != "email: reserved" {
		t.Errorf("the current address: %d %s", answer.status, answer.body)
	}
	if answer := a.sendJSON(t, browser, http.MethodPost, "/api/v1/account/email-changes", map[string]string{"email": "hopper@example.com", "password": "a new horse battery"}); answer.status != http.StatusAccepted {
		t.Fatalf("address change: %d %s", answer.status, answer.body)
	}
	message := a.mails(t, "hopper@example.com", 1)[0]
	match := confirmLink.FindStringSubmatch(message.Body)
	if match == nil || !strings.HasPrefix(match[0], a.origin+"/confirm-email#") {
		t.Fatalf("the email carries no link to confirm:\n%s", message.Body)
	}
	elsewhere := a.browser(t)
	if answer := a.postBefore(t, elsewhere, "/auth/email-confirmations", map[string]string{"token": match[1]}); answer.status != http.StatusNoContent {
		t.Fatalf("confirmation: %d %s", answer.status, answer.body)
	}
	if answer := a.postBefore(t, elsewhere, "/auth/email-confirmations", map[string]string{"token": match[1]}); !answer.failed(t, http.StatusGone, "link_invalid") {
		t.Errorf("the link again: %d %s", answer.status, answer.body)
	}
	account := a.do(t, browser, http.MethodGet, "/api/v1/account", nil)
	if !strings.Contains(string(account.body), `"email":"hopper@example.com"`) {
		t.Errorf("the account after the confirmation: %s", account.body)
	}
	// The link, and notices of the password, of one-time codes on, new recovery codes, off, and of the new address.
	a.mails(t, "grace@example.com", 6)
}

// Where Keycloak signs people in, the settings of the sign-in are Keycloak's.
func TestAccountSecurityIsNotThereWithKeycloak(t *testing.T) {
	a := newApp(t)
	ada := a.person(t, "ada")
	if answer := a.do(t, ada.client, http.MethodGet, "/api/v1/account/security", nil); !answer.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("GET /api/v1/account/security: %d %s", answer.status, answer.body)
	}
	for _, call := range []struct{ method, path string }{
		{http.MethodPut, "/api/v1/account/password"},
		{http.MethodPost, "/api/v1/account/email-changes"},
		{http.MethodPost, "/api/v1/account/one-time-code-setups"},
		{http.MethodPut, "/api/v1/account/one-time-codes"},
		{http.MethodDelete, "/api/v1/account/one-time-codes"},
		{http.MethodPost, "/api/v1/account/recovery-codes"},
		{http.MethodPost, "/api/v1/account/identity-links"},
		{http.MethodDelete, "/api/v1/account/identities/company"},
	} {
		body := map[string]string{"currentPassword": "x", "newPassword": "correct horse battery", "email": "new@example.com", "setupToken": "x", "code": "123456", "password": "x"}
		if answer := a.sendJSON(t, ada.client, call.method, call.path, body); !answer.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s %s: %d %s", call.method, call.path, answer.status, answer.body)
		}
	}
}
