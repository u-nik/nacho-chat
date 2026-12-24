//go:build integration

package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// jobs returns the states of the jobs of one kind, in the order they were queued.
func (a *app) jobs(t *testing.T, kind string) []string {
	t.Helper()
	rows, err := a.Owner(t).Query(t.Context(), "select state::text from river.river_job where kind = $1 order by id", kind)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var states []string
	for rows.Next() {
		var state string
		if err := rows.Scan(&state); err != nil {
			t.Fatal(err)
		}
		states = append(states, state)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return states
}

// An address the mail server refuses for good is not written to again and again, and what is kept about
// the failure names neither the address nor what the server said.
func TestAnInvitationToAnAddressThatDoesNotExistIsGivenUp(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.outbox.Refuse("nobody@example.com")
	a.startWorker(t)
	a.invite(t, ada, acme, "nobody@example.com")
	a.invite(t, ada, acme, "somebody@example.com")

	eventually(t, "the end of both jobs", func() bool {
		return slices.Equal(a.jobs(t, "invitation_email"), []string{"cancelled", "completed"})
	})
	a.mails(t, "somebody@example.com", 1)
	if n := a.count(t, "select count(*) from river.river_job where kind = 'invitation_email' and errors::text like '%nobody@example.com%'"); n != 0 {
		t.Error("the failure kept in the queue names the address")
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'invitation_email' and errors::text like '%code 550%'"); n != 1 {
		t.Errorf("%d jobs carry the code of the refusal, want 1", n)
	}
	// The invitation itself stays: whoever invited sees it in the list and can take it back.
	if got := a.invitations(t, ada, acme); len(got) != 2 {
		t.Errorf("%d invitations listed, want both", len(got))
	}
}

// A mail server that cannot be reached is another matter: the job waits and tries again.
func TestAnInvitationWaitsForAMailServerThatIsDown(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.outbox.SetFail(true)
	a.startWorker(t)
	a.invite(t, ada, acme, "somebody@example.com")
	eventually(t, "the first failed attempt", func() bool {
		return slices.Equal(a.jobs(t, "invitation_email"), []string{"retryable"})
	})
	a.outbox.SetFail(false)
	a.sql(t, "update river.river_job set scheduled_at = now() where kind = 'invitation_email'")
	a.mails(t, "somebody@example.com", 1)
}

// Whoever has not chosen a language reads the one of the person who caused the e-mail: what that person
// has chosen, and only without a choice what their browser asks for. A choice of the recipient beats both.
func TestEmailsAreWrittenInTheLanguageOfWhoCausedThem(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	english := map[string]string{"Accept-Language": "en-GB,en;q=0.9"}
	invite := func(email string) string {
		t.Helper()
		created := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "email", "email": email}, english)
		into[openapi.Invitation](t, created, http.StatusCreated)
		return a.mails(t, email, 1)[0].Subject
	}
	choose := func(who *person, language string) {
		t.Helper()
		account, _ := a.account(t, who)
		if got := a.call(t, who, http.MethodPatch, "/api/v1/account", object{"locale": language}, ifMatch(account.Etag)); got.status != http.StatusOK {
			t.Fatalf("choose a language: status %d, body %q", got.status, got.body)
		}
	}

	if got := invite("one@example.com"); got != "Invitation to the space “Acme”" {
		t.Errorf("inviter without a choice, browser in English: subject %q", got)
	}
	choose(ada, "de")
	if got := invite("two@example.com"); got != "Einladung in den Space „Acme“" {
		t.Errorf("inviter who chose German, browser in English: subject %q", got)
	}
	choose(bob, "en")
	if got := invite(bob.email); got != "Invitation to the space “Acme”" {
		t.Errorf("recipient who chose English: subject %q", got)
	}
}

// A space that was restored before the notice about its deletion went out has no deadline to name any
// more. The notice is dropped; the one about the restoring says what there is to say.
func TestTheNoticeAboutADeletionThatWasTakenBackIsDropped(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); got.status != http.StatusNoContent {
		t.Fatalf("restore: status %d, body %q", got.status, got.body)
	}
	a.startWorker(t)
	eventually(t, "the end of both notices", func() bool {
		return slices.Equal(a.jobs(t, "owner_notice"), []string{"completed", "completed"})
	})
	sent := a.mails(t, ada.email, 1)
	if !strings.Contains(sent[0].Body, "took the deletion of the space “Acme” back") {
		t.Errorf("the one notice that went out:\n%s\n%s", sent[0].Subject, sent[0].Body)
	}
}

// One space that cannot be removed does not keep the others from going. The job reports the failure, so
// it shows up and is tried again.
func TestASpaceThatCannotBeRemovedDoesNotHoldUpTheOthers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	stuck, fine := a.space(t, ada, "stuck"), a.space(t, ada, "fine")
	// Something still points at the first space that does not go with it. No table of the schema does;
	// this one stands for a mistake in a later migration.
	a.sql(t, "create table left_behind (space_id uuid not null references spaces (id))")
	a.sql(t, "insert into left_behind values ($1)", stuck.Id)
	a.sql(t, "update spaces set deleted_at = now() - interval '32 days', purge_at = now() - interval '2 days' where id = $1", stuck.Id)
	a.sql(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", fine.Id)

	a.startWorker(t)
	eventually(t, "the removal of the space behind the stuck one", func() bool {
		return a.count(t, "select count(*) from spaces where id = $1", fine.Id) == 0
	})
	eventually(t, "the report of the failure", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'space_purge' and cardinality(errors) > 0") == 1
	})
	if n := a.count(t, "select count(*) from spaces where id = $1", stuck.Id); n != 1 {
		t.Error("the space something still points at is gone")
	}
}

// Invitations that ran out or were revoked long ago are removed, and with them the invited address.
func TestInvitationsNobodyCanAcceptAnyMoreAreRemovedAfter30Days(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	old, recent, open := a.invite(t, ada, acme, "old@example.com"), a.invite(t, ada, acme, "recent@example.com"), a.invite(t, ada, acme, "open@example.com")
	revoked, _ := a.link(t, ada, acme, nil)
	a.sql(t, "update invitations set expires_at = now() - interval '31 days' where id = $1", old.Id)
	a.sql(t, "update invitations set expires_at = now() - interval '29 days' where id = $1", recent.Id)
	a.sql(t, "update invitations set revoked_at = now() - interval '31 days' where id = $1", revoked.Id)

	a.startWorker(t)
	eventually(t, "the removal of the old invitations", func() bool {
		return a.count(t, "select count(*) from invitations where id = any($1)", []uuid.UUID{old.Id, revoked.Id}) == 0
	})
	if n := a.count(t, "select count(*) from invitations where id = any($1)", []uuid.UUID{recent.Id, open.Id}); n != 2 {
		t.Errorf("%d of the two invitations that are open or ran out recently are left", n)
	}
	if n := a.count(t, "select count(*) from invitations where lower(email) = 'old@example.com'"); n != 0 {
		t.Error("the address of the removed invitation is still stored")
	}
}
