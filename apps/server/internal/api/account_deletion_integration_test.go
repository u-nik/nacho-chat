//go:build integration

package api_test

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// deleteAccount begins the deletion of the account of who, confirmed with email.
func (a *app) deleteAccount(t *testing.T, who *person, email string) answer {
	t.Helper()
	return a.call(t, who, http.MethodPut, "/api/v1/account/deletion", object{"email": email})
}

// lastOwnerOf returns the slugs of the spaces that keep the account of who from being deleted.
func (a *app) lastOwnerOf(t *testing.T, who *person) []string {
	t.Helper()
	check := into[openapi.AccountDeletionCheck](t, a.call(t, who, http.MethodGet, "/api/v1/account/deletion", nil), http.StatusOK)
	slugs := []string{}
	for _, space := range check.LastOwnerOf {
		slugs = append(slugs, space.Slug)
	}
	return slugs
}

// finishDeletion runs the job that finishes the deletion of the account of who, the way worker does. A test
// that calls it does not start worker: so it decides when the job runs.
func (a *app) finishDeletion(t *testing.T, who *person) error {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	service := spaces.NewService(tenants, jobs, a.box, a.public, chat.NewService(tenants, jobs, a.public, a.store))
	return spaces.NewAccountDeleteWorker(tenants, service, a.directory).Work(context.Background(), &river.Job[spaces.AccountDeleteArgs]{
		JobRow: &rivertype.JobRow{ID: 1}, Args: spaces.AccountDeleteArgs{AccountID: who.id},
	})
}

// A space keeps an active owner: whoever is the last one names another or deletes the space first. The
// address of the account confirms which one is meant, and from then on it is signed out everywhere and
// counts as owner nowhere (docs/spezifikation.md 3.1).
func TestTheLastOwnerOfASpaceCannotDeleteTheAccount(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.space(t, mia, "zeta")
	miaMember := a.join(t, ada, acme, mia, "member")

	if got := a.lastOwnerOf(t, ada); !slices.Equal(got, []string{"acme"}) {
		t.Fatalf("Ada is the last owner of %v, want [acme]", got)
	}
	if deleted := a.deleteAccount(t, ada, ada.email); !deleted.failed(t, http.StatusConflict, "last_owner") {
		t.Fatalf("the last owner deletes the account: status %d, body %q", deleted.status, deleted.body)
	}
	a.call(t, ada, http.MethodPatch, spacePath(acme, "/members/", miaMember.Id.String()), object{"role": "owner"})
	if got := a.lastOwnerOf(t, ada); len(got) != 0 {
		t.Fatalf("with Mia as owner Ada is still the last owner of %v", got)
	}
	if deleted := a.deleteAccount(t, ada, mia.email); !deleted.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Fatalf("deletion confirmed with another address: status %d, body %q", deleted.status, deleted.body)
	}

	deleted := a.deleteAccount(t, ada, "  ADA@example.com ")
	if deleted.status != http.StatusNoContent || !strings.Contains(deleted.header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("deletion: status %d, Set-Cookie %q", deleted.status, deleted.header.Get("Set-Cookie"))
	}
	if n := a.count(t, "select count(*) from sessions where account_id = $1", ada.id); n != 0 {
		t.Errorf("%d sessions of the deleted account remain", n)
	}
	// Mia is the one owner left: Ada no longer counts, although the job has not run yet.
	if left := a.call(t, mia, http.MethodDelete, spacePath(acme, "/members/", miaMember.Id.String()), nil); !left.failed(t, http.StatusConflict, "last_owner") {
		t.Errorf("Mia leaves Acme: status %d, body %q", left.status, left.body)
	}

	// Until Keycloak has forgotten Ada as well, a sign-in there still succeeds; here it does not.
	tokens := authtest.Tokens("kc-ada", ada.email, "refresh-ada-again")
	a.idp.AddCode("code-ada-again", tokens)
	a.do(t, ada.client, http.MethodGet, "/auth/login", nil)
	finished := a.do(t, ada.client, http.MethodGet, "/auth/callback?code=code-ada-again&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
	if location := finished.header.Get("Location"); finished.status != http.StatusSeeOther || location != "/login-failed?reason=deleted" {
		t.Errorf("sign-in of the deleted account: status %d, Location %q", finished.status, location)
	}
	if n := a.count(t, "select count(*) from sessions where account_id = $1", ada.id); n != 0 {
		t.Errorf("the sign-in left %d sessions", n)
	}
}

// Two owners of one space who delete their accounts at the same moment do not both leave it: the space is
// locked, and whoever comes second is the last owner.
func TestTwoOwnersWhoDeleteTheirAccountsAtOnceDoNotBothLeave(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "owner")
	for range 5 {
		a.sql(t, "update accounts set deleted_at = null where id in ($1, $2)", ada.id, mia.id)
		answers := make(chan answer, 2)
		for _, who := range []*person{ada, mia} {
			go func() {
				answers <- a.request(t, who.client, http.MethodPut, "/api/v1/account/deletion", jsonHeader(a.writing()), strings.NewReader(`{"email":"`+who.email+`"}`))
			}()
		}
		statuses := []int{(<-answers).status, (<-answers).status}
		slices.Sort(statuses)
		if !slices.Equal(statuses, []int{http.StatusNoContent, http.StatusConflict}) {
			t.Fatalf("both owners delete their accounts at once: %v, want one 204 and one 409", statuses)
		}
		// The one who got through signs in again for the next round.
		for _, who := range []*person{ada, mia} {
			if a.count(t, "select count(*) from sessions where account_id = $1", who.id) == 0 {
				a.sql(t, "update accounts set deleted_at = null where id = $1", who.id)
				a.signInWith(t, who.client, authtest.Tokens("kc-"+who.name, who.email, "refresh-"+who.name+"-"+strings.Repeat("x", len(statuses))))
			}
		}
	}
}

// jsonHeader adds the content type of a JSON body to header.
func jsonHeader(header map[string]string) map[string]string {
	header["Content-Type"] = "application/json"
	return header
}

// The job removes the person at Keycloak first, then from every space: what they wrote stays with a
// nameless author, what only they saw goes, a private channel of theirs alone is deleted, and an invitation
// they sent no longer names them. Last goes the account. A second run finds nothing to do.
func TestADeletedAccountLeavesEverySpaceAndWhatItWroteStays(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "admin")
	general := a.mainChannel(t, ada, acme)
	root := a.say(t, mia, acme, general.Id, "Wer kommt mit?")
	answer := a.reply(t, ada, acme, general.Id, root.Id, "Ich")
	a.notify(t, acme, answer.Id, 100)
	secret := a.channel(t, mia, acme, "geheim", object{"private": true})
	invitation := a.invite(t, mia, acme, "neu@example.com")
	if n := a.count(t, "select count(*) from notifications where member_id = $1", miaMember.Id); n == 0 {
		t.Fatal("Mia has no notification to lose")
	}

	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Errorf("second run: %v", err)
	}
	if got := a.directory.Deleted(); !slices.Equal(got, []string{"kc-mia"}) {
		t.Errorf("deleted at Keycloak: %v, want [kc-mia]", got)
	}

	for _, member := range a.members(t, ada, acme) {
		if member.Id == miaMember.Id {
			t.Errorf("Mia is still among the members: %+v", member)
		}
	}
	history := a.history(t, ada, acme, general.Id, "")
	if i := slices.IndexFunc(history, func(m openapi.Message) bool { return m.Id == root.Id }); i < 0 || history[i].Author.Name != "" || history[i].Author.Id != miaMember.Id {
		t.Errorf("the message of Mia: %+v, want it kept with a nameless author", history)
	}
	checks := map[string]int{
		"select count(*) from conversations where id = $1 and deleted_at is null":                                                  a.count(t, "select count(*) from conversations where id = $1 and deleted_at is null", secret.Id),
		"select count(*) from thread_subscriptions where member_id = $1":                                                           a.count(t, "select count(*) from thread_subscriptions where member_id = $1", miaMember.Id),
		"select count(*) from notifications where member_id = $1":                                                                  a.count(t, "select count(*) from notifications where member_id = $1", miaMember.Id),
		"select count(*) from invitations where id = $1 and invited_by_name <> ''":                                                 a.count(t, "select count(*) from invitations where id = $1 and invited_by_name <> ''", invitation.Id),
		"select count(*) from memberships where id = $1 and (account_id is not null or display_name <> '' or status <> 'removed')": a.count(t, "select count(*) from memberships where id = $1 and (account_id is not null or display_name <> '' or status <> 'removed')", miaMember.Id),
		"select count(*) from accounts where id = $1":                                                                              a.count(t, "select count(*) from accounts where id = $1", mia.id),
	}
	for query, n := range checks {
		if n != 0 {
			t.Errorf("%s: %d, want 0", query, n)
		}
	}
	if n := a.count(t, "select count(*) from audit_events where action = 'member.left' and target_id = $1 and data->>'reason' = 'account_deleted'", miaMember.Id); n != 1 {
		t.Errorf("%d audit events of the leaving, want 1", n)
	}
}

// While Keycloak does not answer, nothing is taken from the spaces: the login would outlive the account.
// The next run does it all.
func TestTheDeletionOfAnAccountWaitsForKeycloak(t *testing.T) {
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "owner")
	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	a.directory.SetFail(true)
	if err := a.finishDeletion(t, mia); err == nil {
		t.Fatal("the deletion finished without Keycloak")
	}
	if n := a.count(t, "select count(*) from memberships where account_id = $1", mia.id); n != 1 {
		t.Errorf("%d memberships of Mia left while Keycloak did not answer, want 1", n)
	}
	a.directory.SetFail(false)
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from memberships where account_id = $1", mia.id); n != 0 {
		t.Errorf("%d memberships of Mia remain", n)
	}
	// Ada, the owner who stays, hears that Mia is no longer one.
	if got := a.jobs(t, "owner_notice"); len(got) == 0 {
		t.Error("no notice to the owners")
	}
}
