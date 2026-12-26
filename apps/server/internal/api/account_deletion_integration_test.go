//go:build integration

package api_test

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth/authtest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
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

// holdDeletions keeps worker from the jobs that finish the deletion of an account from now on, for a test that starts
// worker for other jobs and calls finishDeletion itself.
func (a *app) holdDeletions(t *testing.T) {
	t.Helper()
	a.sql(t, `create function hold_deletions() returns trigger language plpgsql as $$
		begin new.state := 'scheduled'; new.scheduled_at := now() + interval '1 day'; return new; end $$`)
	a.sql(t, `create trigger hold_deletions before insert on river.river_job for each row
		when (new.kind = 'account_delete') execute function hold_deletions()`)
}

// finishDeletion runs the job that finishes the deletion of the account of who, the way worker does. A test
// that calls it does not start worker, or calls holdDeletions before the deletion: so it decides when the job runs, and
// no second run takes the account away under it.
func (a *app) finishDeletion(t *testing.T, who *person) error {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	service := spaces.NewService(tenants, jobs, a.box, a.public, chat.NewService(tenants, jobs, a.public, a.store), a.installation)
	return spaces.NewAccountDeleteWorker(tenants, service, a.store).Work(context.Background(), &river.Job[spaces.AccountDeleteArgs]{
		JobRow: &rivertype.JobRow{ID: 1}, Args: spaces.AccountDeleteArgs{AccountID: who.id},
	})
}

// redoDeletions runs the job that reads the marks of deleted accounts, the way worker does.
func (a *app) redoDeletions(t *testing.T) error {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	service := spaces.NewService(tenants, jobs, a.box, a.public, chat.NewService(tenants, jobs, a.public, a.store), a.installation)
	return spaces.NewDeletionRedoWorker(tenants, service, a.store).Work(context.Background(), &river.Job[spaces.DeletionRedoArgs]{
		JobRow: &rivertype.JobRow{ID: 1}, Args: spaces.DeletionRedoArgs{},
	})
}

// marked says whether the object store holds the mark under key. Marks of the test go when it ends: the
// bucket is shared by every test of the run.
func (a *app) marked(t *testing.T, key string) bool {
	t.Helper()
	t.Cleanup(func() { _ = a.store.Delete(context.Background(), key) })
	_, err := a.store.Size(t.Context(), key)
	if err != nil && !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("look for %s: %v", key, err)
	}
	return err == nil
}

// A deletion leaves a mark in the object store that a rebuild of the database does not take back. Rebuilt on
// a moment before the deletion, the database holds the account again, with its sessions and memberships: The
// job that reads the marks begins the deletion again, even where the account is the last owner of a space.
// A mark goes once no restore reaches back to its day (docs/specification.md 7.4).
func TestADeletionTheDatabaseForgotIsDoneAgain(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ctx := t.Context()
	ada, mia, kim := a.person(t, "ada"), a.person(t, "mia"), a.person(t, "kim")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "member")
	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if !a.marked(t, spaces.DeletionMark(mia.id, time.Now())) && !a.marked(t, spaces.DeletionMark(mia.id, time.Now().Add(-time.Minute))) {
		t.Fatal("the deletion of Mia left no mark")
	}

	// Kim asked for the deletion of her account; the rebuilt database has forgotten it.
	solo := a.space(t, kim, "solo")
	forgotten := spaces.DeletionMark(kim.id, time.Now())
	expired := spaces.DeletionMark(uuid.New(), time.Now().Add(-spaces.DeletionMarkKeep-48*time.Hour))
	elsewhere := spaces.DeletionMark(uuid.New(), time.Now())
	for _, key := range []string{forgotten, expired, elsewhere} {
		if err := a.store.Create(ctx, key, "text/plain", nil); err != nil {
			t.Fatalf("create %s: %v", key, err)
		}
	}
	for range 2 {
		if err := a.redoDeletions(t); err != nil {
			t.Fatalf("redo deletions: %v", err)
		}
	}
	if n := a.count(t, "select count(*) from accounts where id = $1 and deleted_at is not null", kim.id); n != 1 {
		t.Fatal("the deletion of Kim has not begun again")
	}
	if n := a.count(t, "select count(*) from sessions where account_id = $1", kim.id); n != 0 {
		t.Errorf("%d sessions of Kim remain", n)
	}
	if got := a.jobs(t, "account_delete"); len(got) != 2 {
		t.Errorf("account_delete: %v, want the one of Mia and one of Kim", got)
	}
	if !a.marked(t, forgotten) || !a.marked(t, elsewhere) {
		t.Error("a mark that a restore still reaches back to is gone")
	}
	if a.marked(t, expired) {
		t.Error("a mark older than any restore point is still there")
	}

	if err := a.finishDeletion(t, kim); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if n := a.count(t, "select count(*) from accounts where id = $1", kim.id); n != 0 {
		t.Error("the account of Kim is still there")
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1 and account_id is not null", solo.Id); n != 0 {
		t.Errorf("%d members with an account left in the space of Kim", n)
	}
}

// A space keeps an active owner: whoever is the last one names another or deletes the space first. The
// address of the account confirms which one is meant, and from then on it is signed out everywhere and
// counts as owner nowhere (docs/specification.md 3.1).
func TestTheLastOwnerOfASpaceCannotDeleteTheAccount(t *testing.T) {
	t.Parallel()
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

	// The provider still knows Ada and signs her in there; here the account that is being deleted signs in no more.
	tokens := authtest.Tokens("kc-ada", ada.email, "refresh-ada-again")
	a.idp.AddCode("code-ada-again", tokens)
	a.do(t, ada.client, http.MethodGet, auth.ProviderLoginPath+testProvider, nil)
	finished := a.do(t, ada.client, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=code-ada-again&state="+url.QueryEscape(a.idp.LastAuth().State), nil)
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
	t.Parallel()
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

// A request that got past the sign-in just before the deletion of the account began, and waited for the lock on
// the account, makes it an owner or member nowhere: a space it created or restored then would have no active
// owner (docs/specification.md 3.1). A second deletion that waited the same way finds the account signed out.
func TestAnAccountWhoseDeletionHasBegunGetsNoSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	_, token := a.link(t, ada, acme, object{"maxUses": 1})
	old := a.space(t, mia, "old")
	if got := a.call(t, mia, http.MethodPut, spacePath(old, "/deletion"), object{"slug": "old"}); got.status != http.StatusCreated {
		t.Fatalf("deleting the space of Mia: status %d, body %q", got.status, got.body)
	}
	// Her deletion begins; her session stays, as for the requests that are already past the sign-in.
	a.sql(t, "update accounts set deleted_at = now() where id = $1", mia.id)

	attempts := map[string]answer{
		"create":  a.call(t, mia, http.MethodPost, "/api/v1/spaces", object{"name": "New", "slug": "new"}),
		"restore": a.call(t, mia, http.MethodDelete, spacePath(old, "/deletion"), nil),
		"join":    a.call(t, mia, http.MethodPut, "/api/v1/invitations/"+token+"/acceptance", nil),
		"delete":  a.deleteAccount(t, mia, mia.email),
	}
	for what, got := range attempts {
		if !got.failed(t, http.StatusUnauthorized, "unauthenticated") {
			t.Errorf("%s: status %d, body %q", what, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from memberships m join spaces s on s.id = m.space_id where m.account_id = $1 and s.deleted_at is null", mia.id); n != 0 {
		t.Errorf("Mia belongs to %d spaces that are not deleted", n)
	}
}

// jsonHeader adds the content type of a JSON body to header.
func jsonHeader(header map[string]string) map[string]string {
	header["Content-Type"] = "application/json"
	return header
}

// The job removes the person from every space: what they wrote stays with a
// nameless author, what only they saw goes, a private channel of theirs alone is deleted, and an invitation
// they sent no longer names them. Last goes the account. A second run finds nothing to do.
func TestADeletedAccountLeavesEverySpaceAndWhatItWroteStays(t *testing.T) {
	t.Parallel()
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
	into[openapi.Member](t, a.setPicture(t, mia, memberPath(acme, miaMember.Id)+"/avatar", pngOf(t, 32, 32)), http.StatusOK)
	into[openapi.ClientSetting](t, a.call(t, mia, http.MethodPut, "/api/v1/account/client-settings/hotkeys-other", object{"value": object{}}), http.StatusOK)
	if n := a.count(t, "select count(*) from notifications where member_id = $1", miaMember.Id); n == 0 {
		t.Fatal("Mia has no notification to lose")
	}
	into[openapi.ActivityVisit](t, a.call(t, mia, http.MethodPut, spacePath(acme, "/activity/visit"), object{"visitedAt": time.Now()}), http.StatusOK)

	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Errorf("second run: %v", err)
	}
	if n := a.count(t, "select count(*) from account_identities where account_id = $1", mia.id); n != 0 {
		t.Errorf("%d links to identity providers of Mia remain", n)
	}

	for _, member := range a.members(t, ada, acme) {
		if member.Id == miaMember.Id {
			t.Errorf("Mia is still among the members: %+v", member)
		}
	}
	history := a.history(t, ada, acme, general.Id, "")
	if i := slices.IndexFunc(history, func(m openapi.Message) bool { return m.Id == root.Id }); i < 0 || history[i].Author.Name != "" || history[i].Author.Id != miaMember.Id || history[i].Author.AvatarUrl != nil {
		t.Errorf("the message of Mia: %+v, want it kept with a nameless author without a picture", history)
	}
	checks := map[string]int{
		"select count(*) from conversations where id = $1 and deleted_at is null":                                                  a.count(t, "select count(*) from conversations where id = $1 and deleted_at is null", secret.Id),
		"select count(*) from thread_subscriptions where member_id = $1":                                                           a.count(t, "select count(*) from thread_subscriptions where member_id = $1", miaMember.Id),
		"select count(*) from notifications where member_id = $1":                                                                  a.count(t, "select count(*) from notifications where member_id = $1", miaMember.Id),
		"select count(*) from invitations where id = $1 and invited_by_name <> ''":                                                 a.count(t, "select count(*) from invitations where id = $1 and invited_by_name <> ''", invitation.Id),
		"select count(*) from memberships where id = $1 and (account_id is not null or display_name <> '' or status <> 'removed')": a.count(t, "select count(*) from memberships where id = $1 and (account_id is not null or display_name <> '' or status <> 'removed')", miaMember.Id),
		"select count(*) from memberships where id = $1 and activity_visited_at is not null":                                       a.count(t, "select count(*) from memberships where id = $1 and activity_visited_at is not null", miaMember.Id),
		"select count(*) from memberships where id = $1 and avatar_id is not null":                                                 a.count(t, "select count(*) from memberships where id = $1 and avatar_id is not null", miaMember.Id),
		"select count(*) from member_avatars where member_id = $1":                                                                 a.count(t, "select count(*) from member_avatars where member_id = $1", miaMember.Id),
		"select count(*) from accounts where id = $1":                                                                              a.count(t, "select count(*) from accounts where id = $1", mia.id),
		"select count(*) from client_settings where account_id = $1":                                                               a.count(t, "select count(*) from client_settings where account_id = $1", mia.id),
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

// The owners who stay hear that an owner whose account was deleted is no longer one.
func TestTheOwnersWhoStayHearOfADeletedOwner(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, mia, "owner")
	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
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
