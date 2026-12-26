//go:build integration

package api_test

import (
	"image/color"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
)

// The routes of the domains of a space (docs/specification.md 3.34). What the domains do has its tests in
// internal/spaces.

func domainPath(space openapi.Space, domain uuid.UUID, rest ...string) string {
	return spacePath(space, "/domains/", domain.String()) + strings.Join(rest, "")
}

func (a *app) addDomain(t *testing.T, who *person, space openapi.Space, name string) openapi.SpaceDomain {
	t.Helper()
	return into[openapi.SpaceDomain](t, a.call(t, who, http.MethodPost, spacePath(space, "/domains"), object{"domain": name}), http.StatusCreated)
}

// provenDomain adds a domain to the space, puts its record into the DNS and has it checked.
func (a *app) provenDomain(t *testing.T, who *person, space openapi.Space, name string) openapi.SpaceDomain {
	t.Helper()
	domain := a.addDomain(t, who, space, name)
	a.DNS.Set(domain.Record.Name, domain.Record.Value)
	check := into[openapi.SpaceDomainCheck](t, a.call(t, who, http.MethodPost, domainPath(space, domain.Id, "/checks"), nil), http.StatusOK)
	if check.Result != openapi.SpaceDomainCheckFound || check.Domain.State != openapi.SpaceDomainProven {
		t.Fatalf("the check of %s = %+v", name, check)
	}
	return check.Domain
}

func (a *app) joinable(t *testing.T, who *person) []openapi.JoinableSpace {
	t.Helper()
	return into[openapi.JoinableSpaceList](t, a.call(t, who, http.MethodGet, "/api/v1/account/joinable-spaces", nil), http.StatusOK).Items
}

func TestAnOwnerManagesTheDomainsOfTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	created := a.call(t, ada, http.MethodPost, spacePath(acme, "/domains"), object{"domain": "Acme.Example"})
	domain := into[openapi.SpaceDomain](t, created, http.StatusCreated)
	if domain.Domain != "acme.example" || domain.State != openapi.SpaceDomainPending || domain.Record.Name != "_nacho-verification.acme.example" {
		t.Errorf("the new domain = %+v", domain)
	}
	if location := created.header.Get("Location"); location != domainPath(acme, domain.Id) {
		t.Errorf("Location = %q", location)
	}
	if got := into[openapi.SpaceDomain](t, a.call(t, ada, http.MethodGet, created.header.Get("Location"), nil), http.StatusOK); got.Id != domain.Id || got.Record != domain.Record {
		t.Errorf("read at its Location = %+v", got)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/domains"), object{"domain": "acme.example"}); !got.failed(t, http.StatusConflict, "domain_taken") {
		t.Errorf("added again: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPost, spacePath(acme, "/domains"), object{"domain": "gmail.com"}); !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"domain: not_allowed"}) {
		t.Errorf("the domain of a mail provider: status %d, body %q", got.status, got.body)
	}
	check := into[openapi.SpaceDomainCheck](t, a.call(t, ada, http.MethodPost, domainPath(acme, domain.Id, "/checks"), nil), http.StatusOK)
	if check.Result != openapi.SpaceDomainCheckMissing || check.Domain.State != openapi.SpaceDomainPending {
		t.Errorf("checked without a record = %+v", check)
	}
	list := into[openapi.SpaceDomainList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/domains"), nil), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].Id != domain.Id {
		t.Errorf("the list = %+v", list)
	}
	if got := a.call(t, ada, http.MethodDelete, domainPath(acme, domain.Id), nil); got.status != http.StatusNoContent {
		t.Errorf("remove: status %d, body %q", got.status, got.body)
	}
	for method, path := range map[string]string{
		http.MethodGet: domainPath(acme, domain.Id), http.MethodDelete: domainPath(acme, domain.Id), http.MethodPost: domainPath(acme, domain.Id, "/checks"),
	} {
		if got := a.call(t, ada, method, path, nil); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s of a removed domain: status %d, body %q", method, got.status, got.body)
		}
	}
}

// Only owners manage the domains, and only those of their own space.
func TestWhoMayNotManageDomains(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	channel := a.channel(t, ada, acme, "news", nil)
	domain := a.provenDomain(t, ada, acme, "acme.example")
	attempts := func(space openapi.Space) map[string]func(who *person) answer {
		return map[string]func(who *person) answer{
			"list": func(who *person) answer { return a.call(t, who, http.MethodGet, spacePath(space, "/domains"), nil) },
			"add": func(who *person) answer {
				return a.call(t, who, http.MethodPost, spacePath(space, "/domains"), object{"domain": "x.example"})
			},
			"read": func(who *person) answer { return a.call(t, who, http.MethodGet, domainPath(space, domain.Id), nil) },
			"check": func(who *person) answer {
				return a.call(t, who, http.MethodPost, domainPath(space, domain.Id, "/checks"), nil)
			},
			"remove": func(who *person) answer { return a.call(t, who, http.MethodDelete, domainPath(space, domain.Id), nil) },
		}
	}
	people := map[string]*person{"an admin": a.person(t, "bob"), "a member": a.person(t, "cy"), "a guest": a.person(t, "gus")}
	a.join(t, ada, acme, people["an admin"], "admin")
	a.join(t, ada, acme, people["a member"], "member")
	a.guest(t, ada, acme, people["a guest"], channel.Id)
	asked := len(a.DNS.Asked())
	for role, who := range people {
		for what, attempt := range attempts(acme) {
			if got := attempt(who); !got.failed(t, http.StatusForbidden, "forbidden") || strings.Contains(string(got.body), "acme.example") {
				t.Errorf("%s, %s: status %d, body %q", role, what, got.status, got.body)
			}
		}
	}
	for what, attempt := range attempts(acme) {
		if got := attempt(eve); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("somebody of another space, %s: status %d, body %q", what, got.status, got.body)
		}
	}
	// The domain of another space, asked for in one's own.
	for _, what := range []string{"read", "check", "remove"} {
		if got := attempts(globex)[what](eve); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("the domain of another space, %s: status %d, body %q", what, got.status, got.body)
		}
	}
	if len(a.DNS.Asked()) != asked {
		t.Error("the DNS was asked for somebody who may not")
	}
	if got := into[openapi.SpaceDomain](t, a.call(t, ada, http.MethodGet, domainPath(acme, domain.Id), nil), http.StatusOK); got.State != openapi.SpaceDomainProven {
		t.Errorf("after all attempts the domain = %+v", got)
	}
}

// The checks of a space are braked together, whoever of its owners asks; those of another space are not.
func TestChecksOfDomainsAreBrakedPerSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bea, eve := a.person(t, "ada"), a.person(t, "bea"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	a.join(t, ada, acme, bea, "owner")
	first, second := a.addDomain(t, ada, acme, "one.example"), a.addDomain(t, ada, acme, "two.example")
	other := a.addDomain(t, eve, globex, "one.example")
	a.limits.Set.Store(ratelimit.NewSet(ratelimit.Rules{ratelimit.DomainChecks: {Burst: 2, Every: time.Hour}}, nil))
	check := func(who *person, space openapi.Space, domain openapi.SpaceDomain) answer {
		return a.call(t, who, http.MethodPost, domainPath(space, domain.Id, "/checks"), nil)
	}
	if got := check(ada, acme, first); got.status != http.StatusOK {
		t.Errorf("the first check: status %d, body %q", got.status, got.body)
	}
	if got := check(bea, acme, second); got.status != http.StatusOK {
		t.Errorf("the second check: status %d, body %q", got.status, got.body)
	}
	asked := len(a.DNS.Asked())
	if got := check(ada, acme, second); !got.failed(t, http.StatusTooManyRequests, "rate_limited") || got.header.Get("Retry-After") == "" {
		t.Errorf("the third check: status %d, Retry-After %q, body %q", got.status, got.header.Get("Retry-After"), got.body)
	}
	if len(a.DNS.Asked()) != asked {
		t.Error("the braked check asked the DNS")
	}
	if got := check(eve, globex, other); got.status != http.StatusOK {
		t.Errorf("the check of another space: status %d, body %q", got.status, got.body)
	}
}

func TestSomebodyJoinsThroughTheDomainOfTheirAddress(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	a.sql(t, "update accounts set email = 'eve@other.example' where id = $1", eve.id)
	created := a.call(t, ada, http.MethodPost, "/api/v1/spaces", object{"name": "Acme", "slug": "acme", "icon": "🚀"})
	acme := into[openapi.Space](t, created, http.StatusCreated)
	joinPath, iconPath := spacePath(acme, "/join"), "/api/v1/account/joinable-spaces/"+acme.Id.String()+"/icon"

	// Before the domain is proven, for another domain, for a space that is not there: always the same answer.
	refused := func(when string, who *person, path string) {
		t.Helper()
		for method, path := range map[string]string{http.MethodPost: path, http.MethodGet: iconPath} {
			got := a.call(t, who, method, path, nil)
			if !got.failed(t, http.StatusNotFound, "not_found") || strings.Contains(string(got.body), "Acme") {
				t.Errorf("%s, %s: status %d, body %q", when, method, got.status, got.body)
			}
		}
	}
	refused("without a domain", bob, joinPath)
	a.provenDomain(t, ada, acme, "example.com")
	refused("under another domain", eve, joinPath)
	refused("a space that is not there", bob, "/api/v1/spaces/"+uuid.NewString()+"/join")
	refused("a member", ada, joinPath)

	offers := a.joinable(t, bob)
	if len(offers) != 1 || offers[0].Id != acme.Id || offers[0].Space != (openapi.InvitedSpace{Name: "Acme", Icon: "🚀"}) {
		t.Fatalf("bob is offered %+v", offers)
	}
	if raw := string(a.call(t, bob, http.MethodGet, "/api/v1/account/joinable-spaces", nil).body); strings.Contains(raw, "example.com") || strings.Contains(raw, `"slug"`) {
		t.Errorf("the offer says more than name and icon: %s", raw)
	}
	if got := a.joinable(t, eve); len(got) != 0 {
		t.Errorf("eve is offered %+v", got)
	}

	// With a picture, the offer carries its address, and only who is offered the space sees it.
	into[openapi.Space](t, a.setPicture(t, ada, spacePath(acme, "/icon"), asPNG(t, plain(48, 48, color.NRGBA{B: 200, A: 255}))), http.StatusOK)
	offers = a.joinable(t, bob)
	if len(offers) != 1 || offers[0].Space.IconUrl == nil || !strings.HasPrefix(*offers[0].Space.IconUrl, iconPath) {
		t.Fatalf("the offer of a space with a picture = %+v", offers)
	}
	if got := a.call(t, bob, http.MethodGet, *offers[0].Space.IconUrl, nil); got.status != http.StatusOK || !strings.HasPrefix(got.header.Get("Content-Type"), "image/") {
		t.Errorf("the picture: status %d, type %q", got.status, got.header.Get("Content-Type"))
	}
	refused("the picture under another domain", eve, joinPath)

	accepted := a.call(t, bob, http.MethodPost, joinPath, nil)
	joined := into[openapi.InvitationAcceptance](t, accepted, http.StatusCreated)
	if joined.Space.Id != acme.Id || joined.Member.Role != openapi.RoleMember || joined.Space.Membership.MemberId != joined.Member.Id {
		t.Errorf("joined = %+v", joined)
	}
	if location := accepted.header.Get("Location"); location != memberPath(acme, joined.Member.Id) {
		t.Errorf("Location = %q", location)
	}
	if got := slugs(a.spaces(t, bob)); !slices.Equal(got, []string{"acme"}) {
		t.Errorf("bob's spaces = %v", got)
	}
	if got := a.joinable(t, bob); len(got) != 0 {
		t.Errorf("a member is still offered %+v", got)
	}
	refused("again", bob, joinPath)
}

// A deleted account leaves nothing behind that its successor could be known by (specification 3.1): whoever was shut out
// and still receives mail under the domain comes back with a new account. The specification and the user documentation
// say so.
func TestANewAccountIsSomebodyElseToTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.provenDomain(t, ada, acme, "example.com")
	joined := into[openapi.InvitationAcceptance](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/join"), nil), http.StatusCreated)
	a.setStatus(t, ada, acme, joined.Member.Id, "deactivated")
	if got := a.joinable(t, bob); len(got) != 0 {
		t.Fatalf("a deactivated member is offered %+v", got)
	}

	if got := a.deleteAccount(t, bob, bob.email); got.status >= http.StatusBadRequest {
		t.Fatalf("the deletion: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, bob); err != nil {
		t.Fatal(err)
	}
	again := a.person(t, "bob")
	if again.id == bob.id {
		t.Fatal("the account is still the old one")
	}
	if got := a.joinable(t, again); len(got) != 1 || got[0].Id != acme.Id {
		t.Fatalf("the new account is offered %+v", got)
	}
	back := into[openapi.InvitationAcceptance](t, a.call(t, again, http.MethodPost, spacePath(acme, "/join"), nil), http.StatusCreated)
	if back.Member.Id == joined.Member.Id {
		t.Error("the new account got the membership of the old one")
	}
}

// The page shows both without loading again: the owners what became of their domains, the accounts of the domain what
// they are offered. Nobody else hears anything, and the accounts not which space it is.
func TestWhoHearsOfDomains(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bea, cy, bob, eve := a.person(t, "ada"), a.person(t, "bea"), a.person(t, "cy"), a.person(t, "bob"), a.person(t, "eve")
	for _, who := range []*person{ada, bea, cy, eve} {
		a.sql(t, "update accounts set email = $2 where id = $1", who.id, who.name+"@other.example")
	}
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bea, "owner")
	a.join(t, ada, acme, cy, "admin")
	l := a.startRealtime(t)
	adaTab, beaTab, cyTab, bobTab, eveTab := l.open(t, ada), l.open(t, bea), l.open(t, cy), l.open(t, bob), l.open(t, eve)
	all := []*tab{adaTab, beaTab, cyTab, bobTab, eveTab}
	ownersHear := func() {
		t.Helper()
		for _, b := range []*tab{adaTab, beaTab} {
			if got := b.hears(t, "domains.changed")[0]; got.SpaceID != acme.Id {
				t.Errorf("%s heard of the domains of %s", b.who.name, got.SpaceID)
			}
		}
	}

	domain := a.addDomain(t, ada, acme, "example.com")
	ownersHear()
	l.quiet(t, all...)
	check := domainPath(acme, domain.Id, "/checks")
	a.call(t, ada, http.MethodPost, check, nil)
	l.quiet(t, all...)

	a.DNS.Set(domain.Record.Name, domain.Record.Value)
	a.call(t, ada, http.MethodPost, check, nil)
	ownersHear()
	bobTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)
	// Found again: nothing has changed.
	a.call(t, bea, http.MethodPost, check, nil)
	l.quiet(t, all...)
	// Found after days without an answer: the settings no longer have to say so.
	a.sql(t, "update space_domains set last_seen_at = last_seen_at - interval '3 days'")
	a.call(t, ada, http.MethodPost, check, nil)
	ownersHear()
	l.quiet(t, all...)

	// Missing: the owners see it, the offer stays until the domain lapses.
	a.DNS.Clear(domain.Record.Name)
	a.call(t, ada, http.MethodPost, check, nil)
	ownersHear()
	l.quiet(t, all...)
	a.sql(t, "update space_domains set missing_since = missing_since - interval '7 days'")
	a.call(t, ada, http.MethodPost, check, nil)
	ownersHear()
	bobTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)

	// Removing a domain that lets nobody in changes no offer; removing a proven one does.
	if got := a.call(t, ada, http.MethodDelete, domainPath(acme, domain.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	ownersHear()
	l.quiet(t, all...)
	again := a.provenDomain(t, ada, acme, "example.com")
	ownersHear()
	ownersHear()
	bobTab.hearsInvitations(t, uuid.Nil)
	if got := a.call(t, ada, http.MethodDelete, domainPath(acme, again.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	ownersHear()
	bobTab.hearsInvitations(t, uuid.Nil)
	l.quiet(t, all...)

	// Whoever joins hears on every device that the offer is gone.
	a.provenDomain(t, ada, acme, "example.com")
	bobTab.hearsInvitations(t, uuid.Nil)
	into[openapi.InvitationAcceptance](t, a.call(t, bob, http.MethodPost, spacePath(acme, "/join"), nil), http.StatusCreated)
	bobTab.awaits(t, "invitations.changed")
	l.quiet(t, eveTab)
}

// An address counts once its owner has confirmed it: asking for one under the domain opens nothing.
func TestAnAddressThatIsNotConfirmedOpensNothing(t *testing.T) {
	t.Parallel()
	a := newBuiltInApp(t, everybody)
	a.startWorker(t)
	owner := &person{name: "ada", client: a.registered(t, "ada@owner.example", "correct horse battery", 0)}
	grace := &person{name: "grace", client: a.registered(t, "grace@elsewhere.example", "correct horse battery", 0)}
	a.sql(t, "update accounts set name = 'Somebody'")
	acme := a.space(t, owner, "acme")
	a.provenDomain(t, owner, acme, "example.com")

	asked := a.call(t, grace, http.MethodPost, "/api/v1/account/email-changes", object{"email": "grace@example.com", "password": "correct horse battery"})
	if asked.status != http.StatusAccepted {
		t.Fatalf("address change: status %d, body %q", asked.status, asked.body)
	}
	if got := a.joinable(t, grace); len(got) != 0 {
		t.Errorf("before the confirmation, grace is offered %+v", got)
	}
	if got := a.call(t, grace, http.MethodPost, spacePath(acme, "/join"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("before the confirmation, joining: status %d, body %q", got.status, got.body)
	}
	match := confirmLink.FindStringSubmatch(a.mails(t, "grace@example.com", 1)[0].Body)
	if match == nil {
		t.Fatal("the e-mail carries no link to confirm")
	}
	if got := a.postBefore(t, a.browser(t), "/auth/email-confirmations", map[string]string{"token": match[1]}); got.status != http.StatusNoContent {
		t.Fatalf("confirmation: status %d, body %q", got.status, got.body)
	}
	if got := a.joinable(t, grace); len(got) != 1 || got[0].Id != acme.Id {
		t.Errorf("with the address confirmed, grace is offered %+v", got)
	}
}
