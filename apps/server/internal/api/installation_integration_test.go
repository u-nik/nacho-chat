//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

// platformAdmin signs somebody in whose address the installation names a platform admin: the settings of the app
// list <name>@example.com in PlatformAdmins (docs/specification.md 5.3).
func (a *app) platformAdmin(t *testing.T, name string) *person {
	t.Helper()
	if !a.installation.PlatformAdmins.Includes(name + "@example.com") {
		t.Fatalf("the settings of the app do not name %s@example.com a platform admin", name)
	}
	return a.person(t, name)
}

// rootIsPlatformAdmin are the settings of an installation in which root@example.com is the platform admin.
func rootIsPlatformAdmin(settings installation.Settings) installation.Settings {
	settings.PlatformAdmins = installation.PlatformAdmins{"root@example.com"}
	return settings
}

// mayCreateSpaces reads canCreateSpaces from every answer that carries the profile and fails unless all agree.
func (a *app) mayCreateSpaces(t *testing.T, who *person) bool {
	t.Helper()
	account, _ := a.account(t, who)
	bootstrap := into[openapi.Bootstrap](t, a.call(t, who, http.MethodGet, "/api/v1/bootstrap", nil), http.StatusOK)
	updated := into[openapi.Account](t, a.call(t, who, http.MethodPatch, "/api/v1/account", object{"locale": "en"}, ifMatch(account.Etag)), http.StatusOK)
	avatar := into[openapi.Account](t, a.call(t, who, http.MethodDelete, "/api/v1/account/avatar", nil), http.StatusOK)
	answers := map[string]*bool{
		"getAccount": account.CanCreateSpaces, "getBootstrap": bootstrap.Account.CanCreateSpaces,
		"updateAccount": updated.CanCreateSpaces, "deleteAccountAvatar": avatar.CanCreateSpaces,
	}
	for operation, value := range answers {
		if value == nil {
			t.Fatalf("%s of %s: canCreateSpaces is missing", operation, who.name)
		}
		if *value != *account.CanCreateSpaces {
			t.Fatalf("%s of %s: canCreateSpaces %t, getAccount says %t", operation, who.name, *value, *account.CanCreateSpaces)
		}
	}
	return *account.CanCreateSpaces
}

// By default every account creates spaces, a platform admin as well.
func TestEveryAccountCreatesSpacesByDefault(t *testing.T) {
	t.Parallel()
	a := newAppWith(t, rootIsPlatformAdmin(installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}))
	ada, root := a.person(t, "ada"), a.platformAdmin(t, "root")
	for _, who := range []*person{ada, root} {
		if !a.mayCreateSpaces(t, who) {
			t.Errorf("%s may not create spaces", who.name)
		}
		if got := a.call(t, who, http.MethodPost, "/api/v1/spaces", object{"name": "Mine", "slug": "of-" + who.name}); got.status != http.StatusCreated {
			t.Errorf("%s creates a space: status %d, body %q", who.name, got.status, got.body)
		}
	}
}

// An installation may leave creating spaces to its platform admins (docs/specification.md 3.17). Everybody else
// hears so from the profile beforehand and gets forbidden if they try anyway; who they are in other spaces does
// not matter.
func TestOnlyPlatformAdminsCreateSpacesWhereTheInstallationSaysSo(t *testing.T) {
	t.Parallel()
	a := newAppWith(t, rootIsPlatformAdmin(installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationPlatformAdmins,
	}))
	ada, root := a.person(t, "ada"), a.platformAdmin(t, "root")

	if a.mayCreateSpaces(t, ada) {
		t.Error("the profile of ada says ada may create spaces")
	}
	if !a.mayCreateSpaces(t, root) {
		t.Error("the profile of a platform admin says they may not create spaces")
	}
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Mine", "slug": "mine"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Fatalf("ada creates a space: status %d, body %q", got.status, got.body)
	}
	// The format of the request is checked first (docs/specification.md 5.7).
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Mine", "slug": "-"}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("ada creates a space with an invalid address: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from spaces"); n != 0 {
		t.Fatalf("%d spaces after the refusals", n)
	}
	acme := a.space(t, root, "acme")

	_, token := a.link(t, root, acme, nil)
	if got := a.call(t, ada, http.MethodPut, acceptance(token), nil); got.status != http.StatusCreated {
		t.Fatalf("ada joins acme: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Mine", "slug": "mine"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("ada as a member of acme creates a space: status %d, body %q", got.status, got.body)
	}
}

// Where only some addresses or nobody may register, the sign-in does not lead to a registration that would refuse,
// and the e-mail of an invitation does not promise one.
func TestInvitationsFollowWhoMayRegister(t *testing.T) {
	t.Parallel()
	accountSentences := []string{
		"If you do not have an account yet, you create one in the same step.",
		"Hast du noch keinen Account, legst du ihn im selben Schritt an.",
	}
	offersAccount := func(body string) bool {
		for _, sentence := range accountSentences {
			if strings.Contains(body, sentence) {
				return true
			}
		}
		return false
	}
	for _, tc := range []struct {
		name         string
		registration installation.Registration
		// listed and other are invited addresses without an account.
		listed, other bool
		registerPage  bool
	}{
		{"open", installation.Registration{Mode: installation.RegistrationOpen}, true, true, true},
		{"domains", installation.Registration{Mode: installation.RegistrationDomains, Domains: []string{"listed.example"}}, true, false, true},
		{"off", installation.Registration{Mode: installation.RegistrationOff}, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newAppWith(t, installation.Settings{Registration: tc.registration, SpaceCreation: installation.SpaceCreationEveryone})
			a.startWorker(t)
			ada := a.person(t, "ada")
			acme := a.space(t, ada, "acme")
			begin := func(path string) (hint string, register bool) {
				t.Helper()
				started := a.do(t, a.browser(t), http.MethodGet, path, nil)
				target, err := url.Parse(started.header.Get("Location"))
				if started.status != http.StatusSeeOther || err != nil {
					t.Fatalf("%s: status %d, Location %q", path, started.status, started.header.Get("Location"))
				}
				return target.Query().Get("email"), target.Path == "/register"
			}

			if _, register := begin("/auth/register"); register != tc.registerPage {
				t.Errorf("/auth/register opens the registration: %t, want %t", register, tc.registerPage)
			}
			if offered := a.publicConfig(t).Registration; offered != tc.registerPage {
				t.Errorf("the page tells the web client that anybody may register: %t, want %t", offered, tc.registerPage)
			}
			for address, mayRegister := range map[string]bool{"New@Listed.example": tc.listed, "new@other.example": tc.other} {
				a.invite(t, ada, acme, address)
				mail := a.mails(t, address, 1)[0]
				if offersAccount(mail.Body) != mayRegister {
					t.Errorf("e-mail to %s offers a new account: %t, want %t\n%s", address, !mayRegister, mayRegister, mail.Body)
				}
				hint, register := begin("/auth/login?returnTo=/invitations/" + a.tokenIn(t, mail))
				if hint != address || register != mayRegister {
					t.Errorf("sign-in through the invitation to %s: hint %q, registration %t; want registration %t", address, hint, register, mayRegister)
				}
			}
		})
	}
}
