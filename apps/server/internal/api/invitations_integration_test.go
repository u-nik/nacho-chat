//go:build integration

package api_test

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
)

func acceptance(token string) string {
	return "/api/v1/invitations/" + token + "/acceptance"
}

// invite invites an address by e-mail.
func (a *app) invite(t *testing.T, who *person, space openapi.Space, email string) openapi.Invitation {
	t.Helper()
	created := a.call(t, who, http.MethodPost, spacePath(space, "/invitations"), object{"kind": "email", "email": email})
	return into[openapi.Invitation](t, created, http.StatusCreated)
}

func (a *app) invitations(t *testing.T, who *person, space openapi.Space) []openapi.Invitation {
	t.Helper()
	return into[openapi.InvitationList](t, a.call(t, who, http.MethodGet, spacePath(space, "/invitations"), nil), http.StatusOK).Items
}

func TestAnInvitationByEmailIsBoundToItsAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	created := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Acme", "slug": "acme", "icon": "🚀"})
	acme := into[openapi.Space](t, created, http.StatusCreated)

	sent := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "email", "email": " Bob@Example.com "},
		map[string]string{"Accept-Language": "de-DE,de;q=0.9,en;q=0.5"})
	invitation := into[openapi.Invitation](t, sent, http.StatusCreated)
	if invitation.Kind != openapi.Email || invitation.Email == nil || *invitation.Email != "Bob@Example.com" || invitation.Url != nil ||
		invitation.MaxUses == nil || *invitation.MaxUses != 1 || invitation.Uses != 0 || invitation.CreatedBy != acme.Membership.MemberId {
		t.Fatalf("invitation = %+v", invitation)
	}
	if valid := invitation.ExpiresAt.Sub(invitation.CreatedAt); valid < 7*24*time.Hour-time.Minute || valid > 7*24*time.Hour+time.Minute {
		t.Errorf("the invitation is valid for %s, want 7 days", valid)
	}
	if location := sent.header.Get("Location"); location != spacePath(acme, "/invitations/", invitation.Id.String()) {
		t.Errorf("Location = %q", location)
	}
	if got := into[openapi.Invitation](t, a.call(t, ada, http.MethodGet, sent.header.Get("Location"), nil), http.StatusOK); got.Id != invitation.Id {
		t.Errorf("invitation read at its Location = %+v", got)
	}

	// The e-mail goes to the address as typed, in the language of the person inviting: bob has not chosen one.
	message := a.mails(t, "Bob@Example.com", 1)[0]
	token := a.tokenIn(t, message)
	if message.Subject != "Einladung in den Space „Acme“" || !strings.Contains(message.Body, "Ada lädt dich in den Space „Acme“ bei Nacho ein.") {
		t.Errorf("invitation e-mail:\n%s\n%s", message.Subject, message.Body)
	}
	// The token is in the e-mail and nowhere in the database, not even in the queue.
	if n := a.count(t, "select count(*) from river.river_job where args::text like '%' || $1 || '%'", token); n != 0 {
		t.Error("the job queue holds the token of the invitation in the clear")
	}

	// Somebody else who got hold of the link learns that it is not theirs, and nothing about the space.
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		path := "/api/v1/invitations/" + token
		if method == http.MethodPut {
			path = acceptance(token)
		}
		got := a.call(t, eve, method, path, nil)
		if !got.failed(t, http.StatusForbidden, "invitation_not_for_you") || strings.Contains(string(got.body), "Acme") {
			t.Errorf("%s by somebody with another address: status %d, body %q", method, got.status, got.body)
		}
	}
	if got := a.spaces(t, eve); len(got) != 0 {
		t.Errorf("the link of somebody else led into %v", slugs(got))
	}

	// bob signed up as bob@example.com; upper and lower case make no other address.
	preview := into[openapi.InvitationPreview](t, a.call(t, bob, http.MethodGet, "/api/v1/invitations/"+token, nil), http.StatusOK)
	if preview.Space != (openapi.InvitedSpace{Name: "Acme", Icon: "🚀"}) || preview.Kind != openapi.Email || preview.AlreadyMember || !preview.ExpiresAt.Equal(invitation.ExpiresAt) {
		t.Errorf("preview = %+v", preview)
	}
	accepted := a.call(t, bob, http.MethodPut, acceptance(token), nil)
	joined := into[openapi.InvitationAcceptance](t, accepted, http.StatusCreated)
	membership := joined.Space.Membership
	if joined.Member.Role != openapi.RoleMember || joined.Member.Name != "Bob" || joined.Member.Email == nil || joined.Space.Id != acme.Id ||
		membership.MemberId != joined.Member.Id || membership.Role != openapi.RoleMember || membership.Away || membership.Colors != nil {
		t.Fatalf("acceptance = %+v", joined)
	}
	if ada := acme.Membership.Permissions; membership.Permissions == nil || ada == nil || len(*membership.Permissions) == 0 || len(*membership.Permissions) >= len(*ada) {
		t.Errorf("permissions after joining = %v, want those of a member", membership.Permissions)
	}
	if location := accepted.header.Get("Location"); location != memberPath(acme, joined.Member.Id) {
		t.Errorf("Location = %q", location)
	}
	if got := slugs(a.spaces(t, bob)); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("bob's spaces after accepting = %v", got)
	}
	// The link still leads somewhere for the one who used it: into the space. Nothing is created twice.
	again := into[openapi.InvitationAcceptance](t, a.call(t, bob, http.MethodPut, acceptance(token), nil), http.StatusOK)
	if again.Member.Id != joined.Member.Id {
		t.Errorf("second acceptance returns the member %s, want %s", again.Member.Id, joined.Member.Id)
	}
	if got := into[openapi.InvitationPreview](t, a.call(t, bob, http.MethodGet, "/api/v1/invitations/"+token, nil), http.StatusOK); !got.AlreadyMember {
		t.Error("the preview does not tell a member that they are one")
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1", acme.Id); n != 2 {
		t.Errorf("the space has %d memberships, want 2", n)
	}
	// Used once, it is used up: gone from the list, and for anybody else as well.
	if got := a.invitations(t, ada, acme); len(got) != 0 {
		t.Errorf("an accepted invitation is still listed: %+v", got)
	}
	if got := a.call(t, eve, http.MethodPut, acceptance(token), nil); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("a used invitation in other hands: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'member.joined' and target_id = $2", acme.Id, joined.Member.Id); n != 1 {
		t.Errorf("%d audit entries for joining, want 1", n)
	}

	for name, attempt := range map[string]struct {
		body   object
		fields []string
	}{
		"no kind":                      {object{"email": "x@example.com"}, []string{"kind: invalid"}},
		"unknown kind":                 {object{"kind": "sms"}, []string{"kind: invalid"}},
		"no address":                   {object{"kind": "email"}, []string{"email: required"}},
		"empty address":                {object{"kind": "email", "email": " "}, []string{"email: required"}},
		"no address at all":            {object{"kind": "email", "email": "bob"}, []string{"email: invalid"}},
		"name around the address":      {object{"kind": "email", "email": "Bob <bob@example.com>"}, []string{"email: invalid"}},
		"two addresses":                {object{"kind": "email", "email": "a@example.com, b@example.com"}, []string{"email: invalid"}},
		"address with a line break":    {object{"kind": "email", "email": "a@example.com\r\nBcc: b@example.com"}, []string{"email: invalid"}},
		"limits of a link":             {object{"kind": "email", "email": "x@example.com", "maxUses": 3, "expiresInDays": 3}, []string{"expiresInDays: not_allowed", "maxUses: not_allowed"}},
		"address on a link":            {object{"kind": "link", "email": "x@example.com"}, []string{"email: not_allowed"}},
		"link that never runs out":     {object{"kind": "link", "expiresInDays": 0}, []string{"expiresInDays: invalid"}},
		"link for longer than a month": {object{"kind": "link", "expiresInDays": 31}, []string{"expiresInDays: invalid"}},
		"link for nobody":              {object{"kind": "link", "maxUses": 0}, []string{"maxUses: invalid"}},
		"link for too many":            {object{"kind": "link", "maxUses": 1001}, []string{"maxUses: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), attempt.body)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), attempt.fields) {
			t.Errorf("%s: status %d, fields %v, want %v", name, got.status, got.fields(t), attempt.fields)
		}
	}
	if got := a.invitations(t, ada, acme); len(got) != 0 {
		t.Errorf("rejected requests created the invitations %+v", got)
	}
}

// Inviting an address again does not pile up invitations: the one that is open gets a new link and a new
// deadline, and the old link is dead.
func TestInvitingAgainRenewsTheInvitation(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	admin := a.person(t, "cy")
	adminMember := a.join(t, ada, acme, admin, "admin")
	dead := func(what, token string) {
		t.Helper()
		for _, who := range []*person{bob, ada} {
			if got := a.call(t, who, http.MethodGet, "/api/v1/invitations/"+token, nil); !got.failed(t, http.StatusNotFound, "not_found") {
				t.Errorf("%s: preview: status %d, body %q", what, got.status, got.body)
			}
		}
		if got := a.call(t, bob, http.MethodPut, acceptance(token), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s: acceptance: status %d, body %q", what, got.status, got.body)
		}
	}

	first := a.invite(t, ada, acme, bob.email)
	firstToken := a.tokenIn(t, a.mails(t, bob.email, 1)[0])

	// The admin invites the same address, spelled differently.
	second := a.invite(t, admin, acme, "BOB@example.com")
	secondToken := a.tokenIn(t, a.mails(t, bob.email, 2)[1])
	if second.Id != first.Id || second.CreatedBy != adminMember.Id || secondToken == firstToken {
		t.Fatalf("second invitation = %+v, want the first (%s) renewed by the admin", second, first.Id)
	}
	if got := a.invitations(t, ada, acme); len(got) != 1 || got[0].Id != first.Id {
		t.Errorf("open invitations after inviting twice = %+v, want one", got)
	}
	dead("the link of the first e-mail", firstToken)

	// Sending again is the same thing by another name.
	resent := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", first.Id.String(), "/deliveries"), nil)
	third := into[openapi.Invitation](t, resent, http.StatusOK)
	thirdMail := a.mails(t, bob.email, 3)[2]
	thirdToken := a.tokenIn(t, thirdMail)
	if third.Id != first.Id || third.CreatedBy != acme.Membership.MemberId || !third.ExpiresAt.After(second.ExpiresAt) {
		t.Errorf("invitation after sending again = %+v", third)
	}
	if !strings.Contains(thirdMail.Body, "Ada invites you") {
		t.Errorf("the e-mail names somebody else than the one who sent it again:\n%s", thirdMail.Body)
	}
	dead("the link of the second e-mail", secondToken)
	for action, want := range map[string]int{"invitation.created": 1, "invitation.renewed": 2} {
		if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = $2 and target_id = $3", acme.Id, action, first.Id); n != want {
			t.Errorf("%d audit entries %s, want %d", n, action, want)
		}
	}

	// A link is handed out once, there is nothing to send.
	link, _ := a.link(t, ada, acme, nil)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", link.Id.String(), "/deliveries"), nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("send a link again: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", uuid.NewString(), "/deliveries"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("send an invitation again that does not exist: status %d, body %q", got.status, got.body)
	}

	// Revoked, the invitation is over: the link says so, and it is gone for those who manage them.
	revoke := spacePath(acme, "/invitations/", first.Id.String())
	if got := a.call(t, ada, http.MethodDelete, revoke, nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		path := "/api/v1/invitations/" + thirdToken
		if method == http.MethodPut {
			path = acceptance(thirdToken)
		}
		if got := a.call(t, bob, method, path, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
			t.Errorf("%s of a revoked invitation: status %d, body %q", method, got.status, got.body)
		}
	}
	for name, attempt := range map[string]struct{ method, path string }{
		"read":       {http.MethodGet, revoke},
		"revoke":     {http.MethodDelete, revoke},
		"send again": {http.MethodPost, revoke + "/deliveries"},
	} {
		if got := a.call(t, ada, attempt.method, attempt.path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s a revoked invitation: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := a.invitations(t, ada, acme); len(got) != 1 || got[0].Id != link.Id {
		t.Errorf("open invitations after revoking = %+v, want the link", got)
	}
	if got := a.spaces(t, bob); len(got) != 0 {
		t.Errorf("dead links led into %v", slugs(got))
	}

	// After a revocation a new invitation is a new invitation.
	fresh := a.invite(t, ada, acme, bob.email)
	freshToken := a.tokenIn(t, a.mails(t, bob.email, 4)[3])
	if fresh.Id == first.Id {
		t.Error("an invitation after a revoked one reuses its id")
	}
	if got := a.call(t, bob, http.MethodPut, acceptance(freshToken), nil); got.status != http.StatusCreated {
		t.Fatalf("accept the new invitation: status %d, body %q", got.status, got.body)
	}
	// Nothing is sent again once it is accepted.
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations/", fresh.Id.String(), "/deliveries"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("send an accepted invitation again: status %d, body %q", got.status, got.body)
	}
}

func TestInvitationLinks(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, dan := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan")
	acme := a.space(t, ada, "acme")
	gone := func(what string, who *person, token string) {
		t.Helper()
		if got := a.call(t, who, http.MethodGet, "/api/v1/invitations/"+token, nil); !got.failed(t, http.StatusGone, "invitation_gone") {
			t.Errorf("%s: preview: status %d, body %q", what, got.status, got.body)
		}
		if got := a.call(t, who, http.MethodPut, acceptance(token), nil); !got.failed(t, http.StatusGone, "invitation_gone") {
			t.Errorf("%s: acceptance: status %d, body %q", what, got.status, got.body)
		}
	}

	plain, _ := a.link(t, ada, acme, nil)
	if plain.Kind != openapi.Link || plain.Email != nil || plain.MaxUses != nil || plain.Uses != 0 {
		t.Errorf("link without limits = %+v", plain)
	}
	if valid := plain.ExpiresAt.Sub(plain.CreatedAt); valid < 7*24*time.Hour-time.Minute || valid > 7*24*time.Hour+time.Minute {
		t.Errorf("a link is valid for %s by default, want 7 days", valid)
	}
	long, _ := a.link(t, ada, acme, object{"expiresInDays": 30, "maxUses": 1000})
	if valid := long.ExpiresAt.Sub(long.CreatedAt); valid < 30*24*time.Hour-time.Minute || valid > 30*24*time.Hour+time.Minute || long.MaxUses == nil || *long.MaxUses != 1000 {
		t.Errorf("link at the limits = %+v", long)
	}
	// The address of the link is shown once, when it is created.
	if got := into[openapi.Invitation](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/invitations/", plain.Id.String()), nil), http.StatusOK); got.Url != nil {
		t.Error("reading a link invitation later shows its address again")
	}
	if n := a.count(t, "select count(*) from invitations where space_id = $1 and length(token_hash) = 32", acme.Id); n != 2 {
		t.Errorf("%d invitations hold a hash of their token, want 2", n)
	}

	// Two places, and the third person finds it used up.
	limited, token := a.link(t, ada, acme, object{"maxUses": 2})
	preview := into[openapi.InvitationPreview](t, a.call(t, bob, http.MethodGet, "/api/v1/invitations/"+token, nil), http.StatusOK)
	if preview.Space.Name != "Acme" || preview.Kind != openapi.Link || preview.AlreadyMember {
		t.Errorf("preview of a link = %+v", preview)
	}
	if got := a.call(t, bob, http.MethodPut, acceptance(token), nil); got.status != http.StatusCreated {
		t.Fatalf("first use: status %d, body %q", got.status, got.body)
	}
	// Coming back through the link costs no place.
	if got := a.call(t, bob, http.MethodPut, acceptance(token), nil); got.status != http.StatusOK {
		t.Fatalf("use by somebody who is in: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPut, acceptance(token), nil); got.status != http.StatusOK {
		t.Fatalf("use by the owner: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.Invitation](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/invitations/", limited.Id.String()), nil), http.StatusOK); got.Uses != 1 {
		t.Errorf("uses after one person joined = %d", got.Uses)
	}
	if got := a.call(t, cy, http.MethodPut, acceptance(token), nil); got.status != http.StatusCreated {
		t.Fatalf("second use: status %d, body %q", got.status, got.body)
	}
	gone("used up", dan, token)
	// For those inside it keeps leading into the space.
	if got := into[openapi.InvitationPreview](t, a.call(t, cy, http.MethodGet, "/api/v1/invitations/"+token, nil), http.StatusOK); !got.AlreadyMember {
		t.Error("a used-up link does not lead a member into the space")
	}
	if got := a.invitations(t, ada, acme); len(got) != 2 {
		t.Errorf("%d open invitations, want the two without a limit that is reached", len(got))
	}

	// Run out.
	_, token = a.link(t, ada, acme, object{"expiresInDays": 1})
	a.sql(t, "update invitations set expires_at = now() - interval '1 second' where space_id = $1 and id not in ($2, $3, $4)", acme.Id, plain.Id, long.Id, limited.Id)
	gone("run out", dan, token)

	// Switched off for the space: no new links, and the ones out there stop working until it is back on.
	_, token = a.link(t, ada, acme, nil)
	off := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"invitationLinksEnabled": false}}, ifMatch(acme.Etag))
	current := into[openapi.Space](t, off, http.StatusOK)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}); !got.failed(t, http.StatusForbidden, "forbidden") {
		t.Errorf("create a link while links are off: status %d, body %q", got.status, got.body)
	}
	gone("links switched off", dan, token)
	// Invitations by e-mail are not links in that sense.
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "email", "email": "new@example.com"}); got.status != http.StatusCreated {
		t.Errorf("invite by e-mail while links are off: status %d, body %q", got.status, got.body)
	}
	on := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"invitationLinksEnabled": true}}, ifMatch(current.Etag))
	if on.status != http.StatusOK {
		t.Fatalf("switch links on: status %d, body %q", on.status, on.body)
	}
	if got := a.call(t, dan, http.MethodPut, acceptance(token), nil); got.status != http.StatusCreated {
		t.Errorf("use a link after links are back on: status %d, body %q", got.status, got.body)
	}

	// What is no token of this application at all is simply not there.
	for name, bad := range map[string]string{"short": "abc", "unknown": strings.Repeat("A", 43), "not base64": strings.Repeat("!", 43)} {
		if got := a.call(t, dan, http.MethodGet, "/api/v1/invitations/"+bad, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("preview with a %s token: status %d, body %q", name, got.status, got.body)
		}
		if got := a.call(t, dan, http.MethodPut, acceptance(bad), nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("acceptance with a %s token: status %d, body %q", name, got.status, got.body)
		}
	}

	// A deleted space takes its invitations with it, for members too.
	eve := a.person(t, "eve")
	_, token = a.link(t, ada, acme, nil)
	if got := a.call(t, ada, http.MethodPut, spacePath(acme, "/deletion"), object{"slug": "acme"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	gone("space deleted", eve, token)
	gone("space deleted, as a member", bob, token)
	gone("space deleted, as the owner", ada, token)
}

// Two people use the last place of a link at the same moment: one gets it.
func TestTheLastPlaceOfALinkIsGivenOnce(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	people := []*person{a.person(t, "bob"), a.person(t, "cy"), a.person(t, "dan"), a.person(t, "eve")}
	_, token := a.link(t, ada, acme, object{"maxUses": 1})

	statuses := make(chan int, len(people))
	for _, who := range people {
		go func() {
			statuses <- a.call(t, who, http.MethodPut, acceptance(token), nil).status
		}()
	}
	seen := map[int]int{}
	for range people {
		seen[<-statuses]++
	}
	if seen[http.StatusCreated] != 1 || seen[http.StatusGone] != len(people)-1 {
		t.Errorf("answers to four people at once = %v, want one 201 and three 410", seen)
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1", acme.Id); n != 2 {
		t.Errorf("the space has %d memberships, want the owner and one more", n)
	}
	if n := a.count(t, "select uses from invitations where space_id = $1", acme.Id); n != 1 {
		t.Errorf("the link counts %d uses, want 1", n)
	}
}

// What was sent to the address of an account is offered to it after sign-in, without the e-mail at hand.
func TestInvitationsToAnAccountAreOfferedWithoutTheLink(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme, globex, initech := a.space(t, ada, "acme"), a.space(t, eve, "globex"), a.space(t, eve, "initech")
	list := func(who *person, query string) openapi.AccountInvitationList {
		t.Helper()
		return into[openapi.AccountInvitationList](t, a.call(t, who, http.MethodGet, "/api/v1/account/invitations"+query, nil), http.StatusOK)
	}
	accept := func(who *person, id uuid.UUID) answer {
		t.Helper()
		return a.call(t, who, http.MethodPut, "/api/v1/account/invitations/"+id.String()+"/acceptance", nil)
	}

	toAcme := a.invite(t, ada, acme, "BOB@example.com")
	toGlobex := a.invite(t, eve, globex, bob.email)
	toInitech := a.invite(t, eve, initech, bob.email)
	a.link(t, ada, acme, nil) // a link is for whoever has it, not for an address
	a.sql(t, "update invitations set expires_at = expires_at - interval '1 day' where id = $1", toGlobex.Id)

	offered := list(bob, "")
	if len(offered.Items) != 3 || offered.NextCursor != nil {
		t.Fatalf("invitations offered to bob = %+v", offered)
	}
	// The one that runs out first comes first.
	first := offered.Items[0]
	if first.Id != toGlobex.Id || first.Space != (openapi.InvitedSpace{Name: "Globex"}) || first.InvitedBy != "Eve" || !first.ExpiresAt.Before(offered.Items[1].ExpiresAt) {
		t.Errorf("first invitation offered = %+v", first)
	}
	var paged []uuid.UUID
	for query := "?limit=1"; ; {
		page := list(bob, query)
		for _, item := range page.Items {
			paged = append(paged, item.Id)
		}
		if page.NextCursor == nil {
			break
		}
		query = "?limit=1&cursor=" + *page.NextCursor
	}
	if want := []uuid.UUID{offered.Items[0].Id, offered.Items[1].Id, offered.Items[2].Id}; !slices.Equal(paged, want) {
		t.Errorf("invitations in pages of one = %v, want %v", paged, want)
	}
	if got := a.call(t, bob, http.MethodGet, "/api/v1/account/invitations?cursor=AAAA", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("cursor nobody handed out: status %d, body %q", got.status, got.body)
	}
	// Nobody else sees them, and their ids open nothing for anybody else.
	for name, who := range map[string]*person{"the one who invited": ada, "somebody else": eve} {
		if got := list(who, ""); len(got.Items) != 0 {
			t.Errorf("%s is offered %+v", name, got.Items)
		}
	}
	if got := accept(ada, toGlobex.Id); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("accept the invitation of another address by its id: status %d, body %q", got.status, got.body)
	}
	if got := accept(bob, uuid.New()); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("accept an invitation that does not exist: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, bob, http.MethodPut, "/api/v1/account/invitations/nonsense/acceptance", nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("accept an id that is none: status %d, body %q", got.status, got.body)
	}

	accepted := accept(bob, toAcme.Id)
	joined := into[openapi.InvitationAcceptance](t, accepted, http.StatusCreated)
	if joined.Space.Id != acme.Id || joined.Member.Role != openapi.RoleMember || accepted.header.Get("Location") != memberPath(acme, joined.Member.Id) {
		t.Errorf("acceptance = %+v, Location %q", joined, accepted.header.Get("Location"))
	}
	if again := into[openapi.InvitationAcceptance](t, accept(bob, toAcme.Id), http.StatusOK); again.Member.Id != joined.Member.Id {
		t.Errorf("second acceptance returns the member %s, want %s", again.Member.Id, joined.Member.Id)
	}
	if got := list(bob, ""); len(got.Items) != 2 {
		t.Errorf("after accepting one of three, %d are offered", len(got.Items))
	}

	// Revoked or run out, an invitation is not offered and cannot be accepted by its id either.
	if got := a.call(t, eve, http.MethodDelete, spacePath(globex, "/invitations/", toGlobex.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update invitations set expires_at = now() - interval '1 second' where id = $1", toInitech.Id)
	if got := list(bob, ""); len(got.Items) != 0 {
		t.Errorf("revoked and expired invitations are offered: %+v", got.Items)
	}
	for name, id := range map[string]uuid.UUID{"revoked": toGlobex.Id, "run out": toInitech.Id} {
		if got := accept(bob, id); !got.failed(t, http.StatusGone, "invitation_gone") {
			t.Errorf("accept a %s invitation by its id: status %d, body %q", name, got.status, got.body)
		}
	}
	if got := slugs(a.spaces(t, bob)); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("bob's spaces = %v", got)
	}

	// Somebody who is in already is not offered the space again; a deleted space offers nothing.
	a.invite(t, ada, acme, bob.email)
	if got := list(bob, ""); len(got.Items) != 0 {
		t.Errorf("a member is offered an invitation to their own space: %+v", got.Items)
	}
	again := a.invite(t, eve, globex, bob.email)
	if got := list(bob, ""); len(got.Items) != 1 || got.Items[0].Id != again.Id {
		t.Fatalf("a new invitation after the revoked one: %+v", got.Items)
	}
	if got := a.call(t, eve, http.MethodPut, spacePath(globex, "/deletion"), object{"slug": "globex"}); got.status != http.StatusCreated {
		t.Fatalf("delete the space: status %d, body %q", got.status, got.body)
	}
	if got := list(bob, ""); len(got.Items) != 0 {
		t.Errorf("an invitation into a deleted space is offered: %+v", got.Items)
	}
	if got := accept(bob, again.Id); !got.failed(t, http.StatusGone, "invitation_gone") {
		t.Errorf("accept an invitation into a deleted space: status %d, body %q", got.status, got.body)
	}
}

// An address matches in any case, beyond ASCII as well: The collation of the database folds only ASCII.
func TestAnInvitedAddressMatchesInAnyCase(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, zoe := a.person(t, "ada"), a.person(t, "zoe")
	acme := a.space(t, ada, "acme")
	a.sql(t, "update accounts set email = $1 where id = $2", "zoë@example.com", zoe.id)

	invited := a.invite(t, ada, acme, "ZOË@example.com")
	if again := a.invite(t, ada, acme, "Zoë@Example.com"); again.Id != invited.Id {
		t.Errorf("inviting Zoë@Example.com after ZOË@example.com made the invitation %s, want %s renewed", again.Id, invited.Id)
	}
	offered := into[openapi.AccountInvitationList](t, a.call(t, zoe, http.MethodGet, "/api/v1/account/invitations", nil), http.StatusOK)
	if len(offered.Items) != 1 || offered.Items[0].Id != invited.Id {
		t.Fatalf("invitations offered to zoë@example.com = %+v", offered.Items)
	}
	if got := a.call(t, zoe, http.MethodPut, "/api/v1/account/invitations/"+invited.Id.String()+"/acceptance", nil); got.status != http.StatusCreated {
		t.Errorf("acceptance: status %d, body %q", got.status, got.body)
	}
}

func TestWhoMayInvite(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "admin")
	cyMember := a.join(t, ada, acme, cy, "member")
	existing := a.invite(t, ada, acme, "new@example.com")
	one := spacePath(acme, "/invitations/", existing.Id.String())
	attempts := []struct {
		name, method, path string
		body               any
	}{
		{"list", http.MethodGet, spacePath(acme, "/invitations"), nil},
		{"read", http.MethodGet, one, nil},
		{"create a link", http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}},
		{"invite by e-mail", http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "email", "email": "other@example.com"}},
		{"send again", http.MethodPost, one + "/deliveries", nil},
		{"revoke", http.MethodDelete, one, nil},
	}

	for _, attempt := range attempts {
		if got := a.call(t, cy, attempt.method, attempt.path, attempt.body); !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("member, %s: status %d, body %q", attempt.name, got.status, got.body)
		}
	}
	if got := a.invitations(t, ada, acme); len(got) != 1 || got[0].Id != existing.Id {
		t.Fatalf("refused requests changed the invitations to %+v", got)
	}

	// The space lets its members invite.
	if got := a.call(t, ada, http.MethodPatch, spacePath(acme), object{"settings": object{"membersMayInvite": true}}, ifMatch(acme.Etag)); got.status != http.StatusOK {
		t.Fatalf("let members invite: status %d, body %q", got.status, got.body)
	}
	for _, who := range []*person{cy, bob} {
		for _, attempt := range attempts[:5] {
			if got := a.call(t, who, attempt.method, attempt.path, attempt.body); got.status != http.StatusOK && got.status != http.StatusCreated {
				t.Errorf("%s, %s: status %d, body %q", who.name, attempt.name, got.status, got.body)
			}
		}
	}
	created := into[openapi.Invitation](t, a.call(t, cy, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}), http.StatusCreated)
	if created.CreatedBy != cyMember.Id {
		t.Errorf("the member's link is created by %s, want %s", created.CreatedBy, cyMember.Id)
	}
	if got := a.call(t, cy, http.MethodDelete, one, nil); got.status != http.StatusNoContent {
		t.Errorf("member revokes while members may invite: status %d, body %q", got.status, got.body)
	}
}

func TestASpaceSendsAtMost200InvitationsADay(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, other := a.space(t, ada, "acme"), a.space(t, ada, "other")
	existing := a.invite(t, ada, acme, "first@example.com")
	// 198 more went out during the last day, some of them renewals.
	a.sql(t, `insert into audit_events (space_id, id, action, created_at)
		select $1, gen_random_uuid(), case when n % 2 = 0 then 'invitation.created' else 'invitation.renewed' end, now() - interval '23 hours'
		from generate_series(1, 198) n`, acme.Id)

	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}); got.status != http.StatusCreated {
		t.Fatalf("invitation number 200: status %d, body %q", got.status, got.body)
	}
	for name, attempt := range map[string]struct {
		path string
		body any
	}{
		"a link":           {spacePath(acme, "/invitations"), object{"kind": "link"}},
		"an e-mail":        {spacePath(acme, "/invitations"), object{"kind": "email", "email": "second@example.com"}},
		"the same address": {spacePath(acme, "/invitations"), object{"kind": "email", "email": "first@example.com"}},
		"sending again":    {spacePath(acme, "/invitations/", existing.Id.String(), "/deliveries"), nil},
	} {
		if got := a.call(t, ada, http.MethodPost, attempt.path, attempt.body); !got.failed(t, http.StatusTooManyRequests, "limit_reached") {
			t.Errorf("number 201, %s: status %d, body %q", name, got.status, got.body)
		}
	}
	if n := a.count(t, "select count(*) from invitations where space_id = $1", acme.Id); n != 2 {
		t.Errorf("the space has %d invitations, want the 2 from before the limit", n)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'invitation_email'"); n != 1 {
		t.Errorf("%d e-mails queued, want the one from before the limit", n)
	}
	// The limit is per space, and it looks back one day.
	if got := a.call(t, ada, http.MethodPost, spacePath(other, "/invitations"), object{"kind": "link"}); got.status != http.StatusCreated {
		t.Errorf("another space of the same owner: status %d, body %q", got.status, got.body)
	}
	a.sql(t, "update audit_events set created_at = now() - interval '25 hours' where space_id = $1 and created_at < now() - interval '1 hour'", acme.Id)
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/invitations"), object{"kind": "link"}); got.status != http.StatusCreated {
		t.Errorf("a day later: status %d, body %q", got.status, got.body)
	}
}

// Whoever follows the link of an invitation by e-mail without being signed in gets the page of the sign-in with the
// invited address, the registration if nobody has an account with it yet; a provider gets the address as a hint.
func TestSignInThroughAnInvitationStartsWithTheInvitedAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	a.startWorker(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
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

	a.invite(t, ada, acme, "New@Example.com")
	forNew := a.tokenIn(t, a.mails(t, "New@Example.com", 1)[0])
	known := a.invite(t, ada, acme, bob.email)
	forBob := a.tokenIn(t, a.mails(t, bob.email, 1)[0])
	_, link := a.link(t, ada, acme, nil)

	for name, tc := range map[string]struct {
		path     string
		hint     string
		register bool
	}{
		"invited address without an account":               {"/auth/login?returnTo=/invitations/" + forNew, "New@Example.com", true},
		"invited address with an account":                  {"/auth/login?returnTo=/invitations/" + forBob, bob.email, false},
		"registration with an address that has an account": {"/auth/register?returnTo=/invitations/" + forBob, bob.email, false},
		"link for anybody":                                 {"/auth/login?returnTo=/invitations/" + link, "", false},
		"registration through a link":                      {"/auth/register?returnTo=/invitations/" + link, "", true},
		"token nobody handed out":                          {"/auth/login?returnTo=/invitations/" + strings.Repeat("A", 43), "", false},
		"sign-in to somewhere else":                        {"/auth/login?returnTo=/s/acme", "", false},
		"sign-in without a target":                         {"/auth/login", "", false},
	} {
		if hint, register := begin(tc.path); hint != tc.hint || register != tc.register {
			t.Errorf("%s: login hint %q, registration %t; want %q, %t", name, hint, register, tc.hint, tc.register)
		}
	}

	// A revoked invitation presets nothing: its address is nobody's business any more.
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", known.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	if hint, register := begin("/auth/login?returnTo=/invitations/" + forBob); hint != "" || register {
		t.Errorf("revoked invitation: login hint %q, registration %t", hint, register)
	}

	// After signing in at a provider, the person lands on the invitation they came for.
	newcomer := a.browser(t)
	started := a.do(t, newcomer, http.MethodGet, auth.ProviderLoginPath+testProvider+"?returnTo=/invitations/"+forNew, nil)
	if started.status != http.StatusSeeOther || a.idp.LastAuth().LoginHint != "New@Example.com" {
		t.Fatalf("sign-in at the provider: status %d, login hint %q", started.status, a.idp.LastAuth().LoginHint)
	}
	a.idp.AddCode("code-new", authTokens("kc-new", "new@example.com"))
	finished := a.do(t, newcomer, http.MethodGet, auth.ProviderCallbackPath+testProvider+"?code=code-new&state="+a.idp.LastAuth().State, nil)
	if finished.status != http.StatusSeeOther || finished.header.Get("Location") != "/invitations/"+forNew {
		t.Fatalf("callback of the provider: status %d, Location %q", finished.status, finished.header.Get("Location"))
	}
	// The provider knew no name for them, and nobody gets into a space without one: the web client asks for it
	// before anything else, and the API holds the line.
	fresh := &person{client: newcomer}
	if got := a.call(t, fresh, http.MethodPut, acceptance(forNew), nil); !got.failed(t, http.StatusConflict, "name_required") {
		t.Fatalf("accept without a name: status %d, body %q", got.status, got.body)
	}
	if n := a.count(t, "select count(*) from memberships where space_id = $1", acme.Id); n != 1 {
		t.Errorf("%d memberships after the refused acceptance, want the owner alone", n)
	}
	account, _ := a.account(t, fresh)
	if got := a.call(t, fresh, http.MethodPatch, "/api/v1/account", object{"name": "Nia"}, ifMatch(account.Etag)); got.status != http.StatusOK {
		t.Fatalf("choose a name: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.InvitationAcceptance](t, a.call(t, fresh, http.MethodPut, acceptance(forNew), nil), http.StatusCreated); got.Member.Name != "Nia" {
		t.Errorf("member after accepting with a name = %+v", got.Member)
	}
}
