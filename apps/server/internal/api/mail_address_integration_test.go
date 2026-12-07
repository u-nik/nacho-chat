//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

// noticesDone waits until every hint to owners queued so far has run.
func (a *app) noticesDone(t *testing.T) {
	t.Helper()
	eventually(t, "the hints to owners", func() bool {
		return !slices.ContainsFunc(a.jobs(t, "owner_notice"), func(state string) bool { return state != "completed" })
	})
}

// E-mail to an account goes to the address Keycloak holds for the person now, not to the one Nacho saw
// last (docs/specification.md 5.3); a person Keycloak no longer knows, or whose address there is not
// verified, gets none.
func TestEmailsToAnAccountGoToTheAddressKeycloakHoldsNow(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	setRole := func(role string) {
		t.Helper()
		got := a.call(t, ada, http.MethodPatch, spacePath(acme, "/members/"+bobMember.Id.String()), object{"role": role})
		if got.status != http.StatusOK {
			t.Fatalf("make Bob %s: status %d, body %q", role, got.status, got.body)
		}
		a.noticesDone(t)
	}
	const newAddress = "ada.new@example.com"

	// Ada has changed her address at Keycloak and not opened Nacho since.
	a.directory.SetUser("kc-ada", auth.DirectoryUser{Email: newAddress, EmailVerified: true})
	setRole("owner")
	if got := len(a.mails(t, newAddress, 1)); got != 1 {
		t.Errorf("%d hints at Ada's new address, want 1", got)
	}
	if got := len(a.mails(t, bob.email, 1)); got != 1 {
		t.Errorf("%d hints to Bob, want 1", got)
	}
	if got := a.outbox.To(ada.email); len(got) != 0 {
		t.Errorf("%d hints at Ada's old address", len(got))
	}
	// The copy follows, as when a token is renewed.
	if account := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK); account.Email != newAddress {
		t.Errorf("the copy of Ada's address is %q, want %q", account.Email, newAddress)
	}

	// Keycloak no longer knows Bob: the hint about him goes to Ada alone.
	if err := a.directory.DeleteUser(t.Context(), "kc-bob"); err != nil {
		t.Fatal(err)
	}
	setRole("member")
	if got := len(a.mails(t, newAddress, 2)); got != 2 {
		t.Errorf("%d hints at Ada's new address, want 2", got)
	}
	if got := a.outbox.To(bob.email); len(got) != 1 {
		t.Errorf("%d hints to Bob, whom Keycloak no longer knows, want still 1", len(got))
	}

	// An address Keycloak has not verified takes nothing, and the old one does not stand in for it.
	a.directory.SetUser("kc-ada", auth.DirectoryUser{Email: "ada.unverified@example.com"})
	setRole("owner")
	if got := a.outbox.To("ada.unverified@example.com"); len(got) != 0 {
		t.Errorf("%d hints at an address Keycloak has not verified", len(got))
	}
	if got := a.outbox.To(newAddress); len(got) != 2 {
		t.Errorf("%d hints at Ada's earlier address, want still 2", len(got))
	}
}

// The e-mail about what is unread asks Keycloak for the address as well. If Keycloak does not answer, the
// job fails and tries again later; what waits stays unsaid until then.
func TestTheEmailAboutWhatIsUnreadGoesToTheAddressKeycloakHoldsNow(t *testing.T) {
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" have a look")
	a.told(t)
	a.age(t, acme, "16 minutes")
	const newAddress = "bob.new@example.com"
	a.directory.SetUser("kc-bob", auth.DirectoryUser{Email: newAddress, EmailVerified: true})

	a.directory.SetFail(true)
	if err := a.digest(t, acme, bobMember.Id); err == nil {
		t.Fatal("the job ran without an error while Keycloak did not answer")
	}
	if got := len(a.outbox.To(newAddress)) + len(a.outbox.To(bob.email)); got != 0 {
		t.Fatalf("%d e-mails while Keycloak did not answer", got)
	}

	a.directory.SetFail(false)
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := len(a.mails(t, newAddress, 1)); got != 1 {
		t.Errorf("%d e-mails at Bob's new address, want 1", got)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Errorf("%d e-mails at Bob's old address", len(got))
	}
}
