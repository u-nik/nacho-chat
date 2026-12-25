//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// noticesDone waits until every hint to owners queued so far has run.
func (a *app) noticesDone(t *testing.T) {
	t.Helper()
	eventually(t, "the hints to owners", func() bool {
		return !slices.ContainsFunc(a.jobs(t, "owner_notice"), func(state string) bool { return state != "completed" })
	})
}

// E-mail to an account goes to the address it holds now (docs/specification.md 5.3), such as one changed since the
// person last signed in; an account without an address gets none.
func TestEmailsToAnAccountGoToTheAddressItHoldsNow(t *testing.T) {
	t.Parallel()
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

	// Ada's address has changed, as a confirmed change in the settings changes it.
	a.sql(t, "update accounts set email = $2 where id = $1", ada.id, newAddress)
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
	if account := into[openapi.Account](t, a.call(t, ada, http.MethodGet, "/api/v1/account", nil), http.StatusOK); account.Email != newAddress {
		t.Errorf("Ada's address is %q, want %q", account.Email, newAddress)
	}

	// Bob carries no address: the hint about him goes to Ada alone.
	a.sql(t, "update accounts set email = '' where id = $1", bob.id)
	setRole("member")
	if got := len(a.mails(t, newAddress, 2)); got != 2 {
		t.Errorf("%d hints at Ada's new address, want 2", got)
	}
	if got := a.outbox.To(bob.email); len(got) != 1 {
		t.Errorf("%d hints to Bob, who carries no address, want still 1", len(got))
	}
}

// The e-mail about what is unread goes to the address the account holds when it is sent.
func TestTheEmailAboutWhatIsUnreadGoesToTheAddressTheAccountHoldsNow(t *testing.T) {
	t.Parallel()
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
	a.sql(t, "update accounts set email = $2 where id = $1", bob.id, newAddress)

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
