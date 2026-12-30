//go:build integration

package spaces_test

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// The domains of a space and whom they let in (docs/specification.md 3.36). The routes, the events and who may call what
// have their tests in internal/api.

// at creates a person with this address; Domain.Person gives everybody one under example.com.
func at(t *testing.T, d *apptest.Domain, name, email string) *apptest.Person {
	t.Helper()
	who := d.Person(t, name)
	d.SQL(t, "update accounts set email = $2 where id = $1", who.AccountID, email)
	return who
}

func addDomain(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, name string) openapi.SpaceDomain {
	t.Helper()
	domain, err := d.Spaces.AddDomain(t.Context(), who.Actor, space.Id, openapi.SpaceDomainCreate{Domain: name})
	if err != nil {
		t.Fatalf("%s adds %s: %v", who.Name, name, err)
	}
	return domain
}

func getDomain(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, domain openapi.SpaceDomain) openapi.SpaceDomain {
	t.Helper()
	found, err := d.Spaces.GetDomain(t.Context(), who.Actor, space.Id, domain.Id)
	if err != nil {
		t.Fatalf("%s reads %s: %v", who.Name, domain.Domain, err)
	}
	return found
}

// check looks for the record as an owner does with "Check", and expects this result.
func check(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, domain openapi.SpaceDomain, want openapi.SpaceDomainCheckResult) openapi.SpaceDomain {
	t.Helper()
	checked, err := d.Spaces.CheckDomain(t.Context(), who.Actor, space.Id, domain.Id)
	if err != nil {
		t.Fatalf("%s checks %s: %v", who.Name, domain.Domain, err)
	}
	if checked.Result != want {
		t.Fatalf("the check of %s found %q, want %q", domain.Domain, checked.Result, want)
	}
	return checked.Domain
}

// prove adds a domain, puts its record into the DNS and checks it.
func prove(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, name string) openapi.SpaceDomain {
	t.Helper()
	domain := addDomain(t, d, who, space, name)
	d.DNS.Set(domain.Record.Name, domain.Record.Value)
	return check(t, d, who, space, domain, openapi.SpaceDomainCheckFound)
}

// offered returns the slugs of the spaces who is offered, sorted.
func offered(t *testing.T, d *apptest.Domain, who *apptest.Person) []string {
	t.Helper()
	list, err := d.Spaces.ListJoinableSpaces(t.Context(), who.Actor, nil, nil)
	if err != nil {
		t.Fatalf("spaces offered to %s: %v", who.Name, err)
	}
	names := []string{}
	for _, item := range list.Items {
		names = append(names, item.Space.Name)
	}
	slices.Sort(names)
	return names
}

func wantOffered(t *testing.T, d *apptest.Domain, when string, who *apptest.Person, want ...string) {
	t.Helper()
	if got := offered(t, d, who); !slices.Equal(got, append([]string{}, want...)) {
		t.Errorf("%s: %s is offered %v, want %v", when, who.Name, got, want)
	}
}

// staysOut checks that who neither is offered the space nor gets in, and learns nothing from the answer.
func staysOut(t *testing.T, d *apptest.Domain, what string, who *apptest.Person, space openapi.Space) {
	t.Helper()
	if got := offered(t, d, who); slices.Contains(got, space.Name) {
		t.Errorf("%s: %s is offered %v", what, who.Name, got)
	}
	members := d.Count(t, "select count(*) from memberships where space_id = $1 and account_id = $2 and status = 'active'", space.Id, who.AccountID)
	if _, err := d.Spaces.Join(t.Context(), who.Actor, space.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("%s: %s joins: %v, want not_found", what, who.Name, err)
	}
	if n := d.Count(t, "select count(*) from memberships where space_id = $1 and account_id = $2 and status = 'active'", space.Id, who.AccountID); n != members {
		t.Errorf("%s: %s has %d active memberships after being refused, had %d", what, who.Name, n, members)
	}
}

func comesIn(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space) openapi.Member {
	t.Helper()
	accepted, err := d.Spaces.Join(t.Context(), who.Actor, space.Id)
	if err != nil {
		t.Fatalf("%s joins %s: %v", who.Name, space.Slug, err)
	}
	return accepted.Member
}

// passes lets time go by for a domain: everything it notes of its record moves back, and its next check is due.
func passes(t *testing.T, d *apptest.Domain, domain openapi.SpaceDomain, span time.Duration) {
	t.Helper()
	d.SQL(t, `update space_domains
		set proven_at = proven_at - $2::interval, last_seen_at = last_seen_at - $2::interval,
		    missing_since = missing_since - $2::interval, next_check_at = now() - interval '1 second'
		where id = $1`, domain.Id, span)
}

// daily runs the periodic check of worker.
func daily(t *testing.T, d *apptest.Domain) {
	t.Helper()
	if err := spaces.NewDomainCheckWorker(d.Spaces).Work(t.Context(), &river.Job[spaces.DomainCheckArgs]{}); err != nil {
		t.Fatalf("daily check: %v", err)
	}
}

// domainNotices returns whom the notice about a lapsed domain is queued for.
func domainNotices(t *testing.T, d *apptest.Domain) int {
	t.Helper()
	return d.Count(t, "select count(*) from river.river_job where kind = 'owner_notice' and args ->> 'notice' = 'domain_lapsed'")
}

func auditOf(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, action openapi.AuditAction) []openapi.AuditEvent {
	t.Helper()
	list, err := d.Spaces.ListAuditEvents(t.Context(), who.Actor, space.Id, spaces.AuditFilter{Actions: []string{string(action)}}, nil, nil)
	if err != nil {
		t.Fatalf("audit log: %v", err)
	}
	return list.Items
}

func TestADomainOpensTheSpaceOnceItIsProven(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, eve := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob"), at(t, d, "eve", "eve@other.example")
	acme := d.Space(t, ada, "acme")
	news := d.Channel(t, ada, acme, "news")
	isDefault := true
	if _, err := d.Chat.UpdateConversation(t.Context(), ada.Principal(), acme.Id, news.Id, &news.Etag, openapi.ConversationUpdate{Default: &isDefault}); err != nil {
		t.Fatal(err)
	}
	d.Channel(t, ada, acme, "random")

	domain := addDomain(t, d, ada, acme, " Example.COM")
	if domain.Domain != "example.com" || domain.State != openapi.SpaceDomainPending || domain.ProvenAt != nil || domain.LapsesAt != nil ||
		domain.Record.Type != openapi.TXT || domain.Record.Name != "_nacho-verification.example.com" || len(domain.Record.Value) < 32 {
		t.Fatalf("a new domain = %+v", domain)
	}
	staysOut(t, d, "not proven", bob, acme)

	check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing)
	d.DNS.Set(domain.Record.Name, "v=spf1 -all", strings.ToUpper(domain.Record.Value))
	if got := check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing); got.State != openapi.SpaceDomainPending || got.MissingSince != nil {
		t.Errorf("a domain with another record = %+v", got)
	}
	d.DNS.Fail(true)
	check(t, d, ada, acme, domain, openapi.SpaceDomainCheckNoAnswer)
	d.DNS.Fail(false)
	staysOut(t, d, "checked without a record", bob, acme)

	d.DNS.Set(domain.Record.Name, "v=spf1 -all", domain.Record.Value)
	staysOut(t, d, "a record nobody has looked for", bob, acme)
	proven := check(t, d, ada, acme, domain, openapi.SpaceDomainCheckFound)
	if proven.State != openapi.SpaceDomainProven || proven.ProvenAt == nil || proven.LastSeenAt == nil || proven.MissingSince != nil || proven.LapsesAt != nil {
		t.Errorf("a proven domain = %+v", proven)
	}
	wantOffered(t, d, "proven", bob, "Acme")
	staysOut(t, d, "another domain", eve, acme)
	staysOut(t, d, "a member already", ada, acme)

	member := comesIn(t, d, bob, acme)
	if member.Role != openapi.RoleMember || member.Name != "Bob" {
		t.Errorf("bob joined as %+v", member)
	}
	channels, err := d.Chat.ListConversations(t.Context(), bob.Principal(), acme.Id, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, channel := range channels.Items {
		if channel.Kind == openapi.Public {
			names = append(names, channel.Name)
		}
	}
	slices.Sort(names)
	if want := []string{d.MainChannel(t, ada, acme).Name, "news"}; !slices.Equal(names, want) {
		t.Errorf("bob is in %v, want %v", names, want)
	}
	staysOut(t, d, "a member after joining", bob, acme)

	for action, actor := range map[openapi.AuditAction]uuid.UUID{
		"domain.added": acme.Membership.MemberId, "domain.proven": acme.Membership.MemberId, "member.joined": member.Id,
	} {
		entries := auditOf(t, d, ada, acme, action)
		if len(entries) != 1 || entries[0].Actor == nil || entries[0].Actor.Id != actor || entries[0].Data["domain"] != "example.com" {
			t.Errorf("%s: %+v", action, entries)
			continue
		}
		if entry := entries[0]; action == "member.joined" && (entry.Data["role"] != "member" || entry.Data["invitation"] != nil) {
			t.Errorf("the entry of joining says %v", entry.Data)
		} else if action != "member.joined" && (entry.Target.Type != "domain" || entry.Target.Id != domain.Id || entry.Target.Name == nil || *entry.Target.Name != "example.com") {
			t.Errorf("%s is about %+v", action, entry.Target)
		}
	}
}

// A domain covers itself and no other, however an address spells it.
func TestWhichAddressesADomainCovers(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme, globex, umlaut := d.Space(t, ada, "acme"), d.Space(t, ada, "globex"), d.Space(t, ada, "umlaut")
	prove(t, d, ada, acme, "example.com")
	prove(t, d, ada, globex, "mail.example.com")
	prove(t, d, ada, umlaut, "MÜNCHEN.example")
	bob := d.Person(t, "bob")
	for address, want := range map[string][]string{
		"bob@example.com":               {"Acme"},
		"Bob@EXAMPLE.Com":               {"Acme"},
		"bob@mail.example.com":          {"Globex"},
		"bob@www.mail.example.com":      nil,
		"bob@notexample.com":            nil,
		"bob@example.com.evil.example":  nil,
		"bob@example.org":               nil,
		"bob+example.com@other.example": nil,
		"bob@münchen.example":           {"Umlaut"},
		"bob@xn--mnchen-3ya.example":    {"Umlaut"},
		"bob@XN--MNCHEN-3YA.example":    {"Umlaut"},
		"bob@munchen.example":           nil,
		// The Kelvin sign is a k in lower case, but no address under it is one of a domain with a k.
		"bob@\u212aexample.com": nil,
		"":                      nil,
	} {
		d.SQL(t, "update accounts set email = $2 where id = $1", bob.AccountID, address)
		wantOffered(t, d, fmt.Sprintf("the address %q", address), bob, want...)
	}
}

// Whoever has belonged to the space in any way is not offered it (docs/specification.md 3.4): only a newer invitation
// brings somebody back who was removed or left.
func TestWhoeverBelongedToTheSpaceIsNotOfferedIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme := d.Space(t, ada, "acme")
	channel := d.Channel(t, ada, acme, "news")
	removed, left, deactivated, guest := d.Person(t, "rea"), d.Person(t, "leo"), d.Person(t, "dan"), d.Person(t, "gus")
	reaMember := d.Join(t, ada, acme, removed)
	leoMember := d.Join(t, ada, acme, left)
	danMember := d.Join(t, ada, acme, deactivated)
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, reaMember.Id, false); err != nil {
		t.Fatal(err)
	}
	if err := d.Spaces.RemoveMember(t.Context(), left.Actor, acme.Id, leoMember.Id, false); err != nil {
		t.Fatal(err)
	}
	off := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, danMember.Id, openapi.MemberUpdate{Status: &off}); err != nil {
		t.Fatal(err)
	}
	guestRole, email := openapi.InvitedRoleGuest, "gus@example.com"
	invitation, err := d.Spaces.CreateInvitation(t.Context(), ada.Actor, acme.Id, openapi.InvitationCreate{
		Kind: openapi.Email, Email: &email, Role: &guestRole, ChannelIds: &[]uuid.UUID{channel.Id},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := d.Spaces.AcceptAccountInvitation(t.Context(), guest.Actor, invitation.Id); err != nil {
		t.Fatal(err)
	}

	prove(t, d, ada, acme, "example.com")
	staysOut(t, d, "removed", removed, acme)
	staysOut(t, d, "left", left, acme)
	staysOut(t, d, "deactivated", deactivated, acme)
	staysOut(t, d, "a guest", guest, acme)
	if role := d.Count(t, "select count(*) from memberships where space_id = $1 and account_id = $2 and role = 'guest'", acme.Id, guest.AccountID); role != 1 {
		t.Error("the guest is no guest any more")
	}
	wantOffered(t, d, "never there", d.Person(t, "new"), "Acme")

	// The end of a membership in this space says nothing about another one of the same domain.
	eve := at(t, d, "eve", "eve@owner.example")
	globex := d.Space(t, eve, "globex")
	prove(t, d, eve, globex, "example.com")
	wantOffered(t, d, "removed elsewhere", removed, "Globex")

	if back := d.Join(t, ada, acme, removed); back.Id != reaMember.Id || back.Role != openapi.RoleMember {
		t.Errorf("a newer invitation brings rea back as %+v", back)
	}
}

// That holds for the account, not for the person behind it: a deleted one leaves nothing behind that a new one with the
// same address could be known by (docs/specification.md 3.1). An address confirmed once counts from then on.
func TestANewAccountOfSomebodyShutOutIsOfferedTheSpace(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme := d.Space(t, ada, "acme")
	prove(t, d, ada, acme, "example.com")
	deactivated, removed := d.Person(t, "dan"), d.Person(t, "rea")
	danMember, reaMember := comesIn(t, d, deactivated, acme), comesIn(t, d, removed, acme)
	off := openapi.MemberUpdateStatusDeactivated
	if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, danMember.Id, openapi.MemberUpdate{Status: &off}); err != nil {
		t.Fatal(err)
	}
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, reaMember.Id, false); err != nil {
		t.Fatal(err)
	}

	for name, old := range map[string]*apptest.Person{"dan": deactivated, "rea": removed} {
		staysOut(t, d, name, old, acme)
		if err := d.Spaces.DeleteAccount(t.Context(), old.AccountID, name+"@example.com"); err != nil {
			t.Fatal(err)
		}
		deletion := spaces.NewAccountDeleteWorker(d.Tenants, d.Spaces, d.Deps.Store)
		if err := deletion.Work(t.Context(), &river.Job[spaces.AccountDeleteArgs]{Args: spaces.AccountDeleteArgs{AccountID: old.AccountID}}); err != nil {
			t.Fatalf("delete the account of %s: %v", name, err)
		}
		again := d.Person(t, name)
		if again.AccountID == old.AccountID {
			t.Fatalf("%s still has the old account", name)
		}
		d.SQL(t, "update accounts set email_confirmed_at = now() - interval '2 years' where id = $1", again.AccountID)
		wantOffered(t, d, "with a new account", again, "Acme")
		if back := comesIn(t, d, again, acme); back.Id == danMember.Id || back.Id == reaMember.Id {
			t.Errorf("%s got the old membership back", name)
		}
	}
}

// The record of a proven domain is looked for every day. Missing for seven days, it lets nobody in any more and every
// owner hears of it; whoever came through it stays. A question without an answer counts for nothing.
func TestADomainLapsesOnceItsRecordHasBeenMissingForSevenDays(t *testing.T) {
	t.Parallel()
	const day = 24 * time.Hour
	d := apptest.NewDomain(t)
	ada, bea, cy := at(t, d, "ada", "ada@owner.example"), at(t, d, "bea", "bea@owner.example"), at(t, d, "cy", "cy@owner.example")
	acme := d.Space(t, ada, "acme")
	for who, role := range map[*apptest.Person]openapi.Role{bea: openapi.RoleOwner, cy: openapi.RoleAdmin} {
		member := d.Join(t, ada, acme, who)
		if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, member.Id, openapi.MemberUpdate{Role: &role}); err != nil {
			t.Fatal(err)
		}
	}
	domain := prove(t, d, ada, acme, "example.com")
	bob, fay := d.Person(t, "bob"), d.Person(t, "fay")
	bobMember := comesIn(t, d, bob, acme)

	// Found again: seen now, checked again tomorrow.
	passes(t, d, domain, day)
	daily(t, d)
	seen := getDomain(t, d, ada, acme, domain)
	if seen.State != openapi.SpaceDomainProven || time.Since(*seen.LastSeenAt) > time.Minute || time.Since(*seen.ProvenAt) < day {
		t.Errorf("seen again = %+v", seen)
	}
	if n := d.Count(t, "select count(*) from space_domains where next_check_at between now() + interval '23 hours' and now() + interval '25 hours'"); n != 1 {
		t.Error("the next check is not a day away")
	}

	// No answer for longer than seven days: no missing record. Asked again in an hour.
	d.DNS.Fail(true)
	for range 9 {
		passes(t, d, domain, day)
		daily(t, d)
	}
	if got := getDomain(t, d, ada, acme, domain); got.State != openapi.SpaceDomainProven || got.MissingSince != nil {
		t.Errorf("without an answer = %+v", got)
	}
	if n := d.Count(t, "select count(*) from space_domains where next_check_at between now() + interval '55 minutes' and now() + interval '65 minutes'"); n != 1 {
		t.Error("the next check is not an hour away")
	}
	check(t, d, ada, acme, domain, openapi.SpaceDomainCheckNoAnswer)
	d.DNS.Fail(false)

	// Missing for three days, then back: that counts for nothing later on.
	d.DNS.Clear(domain.Record.Name)
	passes(t, d, domain, day)
	daily(t, d)
	missing := getDomain(t, d, ada, acme, domain)
	if missing.State != openapi.SpaceDomainProven || missing.MissingSince == nil || time.Since(*missing.MissingSince) > time.Minute ||
		missing.LapsesAt == nil || !missing.LapsesAt.Equal(missing.MissingSince.Add(7*day)) {
		t.Errorf("missing = %+v", missing)
	}
	wantOffered(t, d, "missing since today", fay, "Acme")
	passes(t, d, domain, 3*day)
	d.DNS.Set(domain.Record.Name, domain.Record.Value)
	daily(t, d)
	if got := getDomain(t, d, ada, acme, domain); got.MissingSince != nil || got.LapsesAt != nil {
		t.Errorf("back = %+v", got)
	}

	// Missing again, for nearly seven days and then for all of them. An answer that is none in between ends nothing.
	d.DNS.Clear(domain.Record.Name)
	passes(t, d, domain, day)
	daily(t, d)
	passes(t, d, domain, 6*day)
	d.DNS.Fail(true)
	daily(t, d)
	d.DNS.Fail(false)
	passes(t, d, domain, 23*time.Hour)
	daily(t, d)
	if got := getDomain(t, d, ada, acme, domain); got.State != openapi.SpaceDomainProven {
		t.Errorf("after less than seven days = %+v", got)
	}
	if n := d.Count(t, "select count(*) from space_domains where next_check_at <= now() + interval '61 minutes'"); n != 1 {
		t.Error("the check that ends the seven days is not at their end")
	}
	wantOffered(t, d, "missing for nearly seven days", fay, "Acme")
	if n := domainNotices(t, d); n != 0 {
		t.Errorf("%d notices before the domain lapsed", n)
	}
	passes(t, d, domain, 2*time.Hour)
	daily(t, d)
	if got := getDomain(t, d, ada, acme, domain); got.State != openapi.SpaceDomainLapsed || got.LapsesAt != nil || got.MissingSince == nil {
		t.Errorf("after seven days = %+v", got)
	}
	staysOut(t, d, "lapsed", fay, acme)
	if n := domainNotices(t, d); n != 2 {
		t.Errorf("%d notices, want one for each of the two owners", n)
	}
	entries := auditOf(t, d, ada, acme, "domain.lapsed")
	if len(entries) != 1 || entries[0].Actor != nil || entries[0].Data["domain"] != "example.com" {
		t.Errorf("the audit log says %+v", entries)
	}
	if n := d.Count(t, "select count(*) from memberships where id = $1 and status = 'active'", bobMember.Id); n != 1 {
		t.Error("bob, who came through the domain, lost the membership")
	}

	// Lapsed, nobody looks for the record but an owner who asks; found, it lets people in again.
	d.DNS.Set(domain.Record.Name, domain.Record.Value)
	asked := len(d.DNS.Asked())
	daily(t, d)
	if len(d.DNS.Asked()) != asked {
		t.Error("the record of a lapsed domain is looked for without an owner asking")
	}
	staysOut(t, d, "lapsed, with the record back", fay, acme)
	if again := check(t, d, bea, acme, domain, openapi.SpaceDomainCheckFound); again.State != openapi.SpaceDomainProven || time.Since(*again.ProvenAt) > time.Minute || again.MissingSince != nil {
		t.Errorf("proven again = %+v", again)
	}
	comesIn(t, d, fay, acme)
	if n := len(auditOf(t, d, ada, acme, "domain.proven")); n != 2 {
		t.Errorf("%d entries of proving, want 2", n)
	}
}

// An owner who asks about a proven domain learns the same, and lets it lapse the same way.
func TestTheCheckOfAnOwnerCountsLikeTheDailyOne(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob")
	ada.Language = "de"
	acme := d.Space(t, ada, "acme")
	domain := prove(t, d, ada, acme, "example.com")
	d.DNS.Set(domain.Record.Name)
	first := check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing)
	if first.State != openapi.SpaceDomainProven || first.MissingSince == nil {
		t.Fatalf("missing = %+v", first)
	}
	if second := check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing); !second.MissingSince.Equal(*first.MissingSince) {
		t.Errorf("asking again moves the beginning from %s to %s", first.MissingSince, second.MissingSince)
	}
	passes(t, d, domain, 7*24*time.Hour)
	if got := check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing); got.State != openapi.SpaceDomainLapsed {
		t.Errorf("after seven days = %+v", got)
	}
	staysOut(t, d, "lapsed", bob, acme)
	if entries := auditOf(t, d, ada, acme, "domain.lapsed"); len(entries) != 1 || entries[0].Actor != nil {
		t.Errorf("the entry of lapsing names somebody: %+v", entries)
	}
	if n := domainNotices(t, d); n != 1 {
		t.Errorf("%d notices, want 1", n)
	}
	// Somebody asked whose browser says a language: whoever has chosen none reads the notice in it.
	if n := d.Count(t, "select count(*) from river.river_job where kind = 'owner_notice' and args ->> 'language' = 'de'"); n != 1 {
		t.Errorf("%d notices in the language of the owner who asked, want 1", n)
	}
	check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing)
	if n := domainNotices(t, d); n != 1 {
		t.Errorf("%d notices after a check of the lapsed domain, want still 1", n)
	}
}

func TestTheDailyCheckAsksOnlyAboutWhatIsDue(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme, gone := d.Space(t, ada, "acme"), d.Space(t, ada, "gone")
	due := prove(t, d, ada, acme, "due.example")
	prove(t, d, ada, acme, "fresh.example")
	addDomain(t, d, ada, acme, "pending.example")
	deleted := prove(t, d, ada, gone, "deleted.example")
	passes(t, d, due, 24*time.Hour)
	passes(t, d, deleted, 24*time.Hour)
	if _, _, err := d.Spaces.Delete(t.Context(), ada.Actor, gone.Id, openapi.SpaceDeletionRequest{Slug: gone.Slug}); err != nil {
		t.Fatal(err)
	}
	staysOut(t, d, "a deleted space", at(t, d, "bob", "bob@deleted.example"), gone)

	before := len(d.DNS.Asked())
	daily(t, d)
	if got := d.DNS.Asked()[before:]; !slices.Equal(got, []string{"_nacho-verification.due.example"}) {
		t.Errorf("the check asked for %v", got)
	}
}

func TestTwoSpacesMayProveTheSameDomain(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve, bob := at(t, d, "ada", "ada@owner.example"), at(t, d, "eve", "eve@owner.example"), d.Person(t, "bob")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, eve, "globex")
	first, second := addDomain(t, d, ada, acme, "example.com"), addDomain(t, d, eve, globex, "example.com")
	if first.Record.Name != second.Record.Name || first.Record.Value == second.Record.Value {
		t.Fatalf("the records %+v and %+v", first.Record, second.Record)
	}
	d.DNS.Set(first.Record.Name, first.Record.Value)
	check(t, d, ada, acme, first, openapi.SpaceDomainCheckFound)
	check(t, d, eve, globex, second, openapi.SpaceDomainCheckMissing)
	wantOffered(t, d, "proven by one", bob, "Acme")
	d.DNS.Set(first.Record.Name, first.Record.Value, second.Record.Value)
	check(t, d, eve, globex, second, openapi.SpaceDomainCheckFound)
	wantOffered(t, d, "proven by both", bob, "Acme", "Globex")

	size := 1
	page, err := d.Spaces.ListJoinableSpaces(t.Context(), bob.Actor, nil, &size)
	if err != nil || len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("the first of two pages = %+v, %v", page, err)
	}
	rest, err := d.Spaces.ListJoinableSpaces(t.Context(), bob.Actor, page.NextCursor, &size)
	if err != nil || len(rest.Items) != 1 || rest.NextCursor != nil || rest.Items[0].Id == page.Items[0].Id {
		t.Fatalf("the second of two pages = %+v, %v", rest, err)
	}

	comesIn(t, d, bob, globex)
	wantOffered(t, d, "a member of one", bob, "Acme")
	if err := d.Spaces.RemoveDomain(t.Context(), ada.Actor, acme.Id, first.Id); err != nil {
		t.Fatal(err)
	}
	staysOut(t, d, "the domain removed from the space", bob, acme)
	if got := getDomain(t, d, eve, globex, second); got.State != openapi.SpaceDomainProven {
		t.Errorf("the domain of the other space = %+v", got)
	}
}

func TestWhatADomainMayBe(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, eve := at(t, d, "ada", "ada@owner.example"), at(t, d, "eve", "eve@owner.example")
	acme := d.Space(t, ada, "acme")
	add := func(who *apptest.Person, space openapi.Space, name string) error {
		_, err := d.Spaces.AddDomain(t.Context(), who.Actor, space.Id, openapi.SpaceDomainCreate{Domain: name})
		return err
	}
	for name, field := range map[string]string{
		"":                                 "domain: required",
		"not a domain":                     "domain: invalid",
		"https://example.com":              "domain: invalid",
		"GMail.com":                        "domain: not_allowed",
		strings.Repeat("a.", 120) + "a.de": "domain: too_long",
	} {
		if err := add(ada, acme, name); !apptest.Refused(err, apierror.CodeInvalidRequest, field) {
			t.Errorf("%q: %v, want %s", name, err, field)
		}
	}
	addDomain(t, d, ada, acme, "münchen.example")
	for _, again := range []string{"münchen.example", "MÜNCHEN.example", "xn--mnchen-3ya.example"} {
		if err := add(ada, acme, again); !apptest.Refused(err, apierror.CodeDomainTaken) {
			t.Errorf("%s again: %v, want domain_taken", again, err)
		}
	}
	if err := add(eve, d.Space(t, eve, "globex"), "münchen.example"); err != nil {
		t.Errorf("the same domain in another space: %v", err)
	}
	for i := 1; i < spaces.MaxDomainsPerSpace; i++ {
		addDomain(t, d, ada, acme, fmt.Sprintf("d%d.example", i))
	}
	if err := add(ada, acme, "one-more.example"); !apptest.Refused(err, apierror.CodeLimitReached) {
		t.Errorf("one more than the limit: %v", err)
	}
	list, err := d.Spaces.ListDomains(t.Context(), ada.Actor, acme.Id)
	if err != nil || len(list.Items) != spaces.MaxDomainsPerSpace || list.Items[0].Domain != "münchen.example" {
		t.Errorf("the list = %+v, %v", list, err)
	}
}

// The value belongs to the domain as it was added: whoever removes it and adds it again proves it again.
func TestADomainAddedAgainNeedsANewRecord(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	before := prove(t, d, ada, acme, "example.com")
	bobMember := comesIn(t, d, bob, acme)
	if err := d.Spaces.RemoveDomain(t.Context(), ada.Actor, acme.Id, before.Id); err != nil {
		t.Fatal(err)
	}
	if err := d.Spaces.RemoveDomain(t.Context(), ada.Actor, acme.Id, before.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("removing it again: %v, want not_found", err)
	}
	if n := d.Count(t, "select count(*) from memberships where id = $1 and status = 'active'", bobMember.Id); n != 1 {
		t.Error("bob, who came through the domain, lost the membership")
	}
	entries := auditOf(t, d, ada, acme, "domain.removed")
	if len(entries) != 1 || entries[0].Data["domain"] != "example.com" || entries[0].Target.Name != nil {
		t.Errorf("the entry of removing = %+v", entries)
	}
	after := addDomain(t, d, ada, acme, "example.com")
	if after.Record.Value == before.Record.Value {
		t.Error("the value is the same as before")
	}
	check(t, d, ada, acme, after, openapi.SpaceDomainCheckMissing)
	staysOut(t, d, "added again", d.Person(t, "fay"), acme)
}

// proof answers the question of a check with a function: what happens while the answer is on its way.
type proof func(ctx context.Context, domain, value string) (bool, error)

func (p proof) Holds(ctx context.Context, domain, value string) (bool, error) {
	return p(ctx, domain, value)
}

// The DNS is asked outside of any transaction, so everything may have changed when its answer is there.
func TestAnAnswerCountsForTheDomainAsItIsThen(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bea := at(t, d, "ada", "ada@owner.example"), at(t, d, "bea", "bea@owner.example")
	acme := d.Space(t, ada, "acme")
	beaMember := d.Join(t, ada, acme, bea)
	setRole := func(role openapi.Role) {
		t.Helper()
		if _, err := d.Spaces.UpdateMember(t.Context(), ada.Actor, acme.Id, beaMember.Id, openapi.MemberUpdate{Role: &role}); err != nil {
			t.Fatal(err)
		}
	}
	setRole(openapi.RoleOwner)
	domain := prove(t, d, ada, acme, "example.com")
	// answers makes the next question wait for what happens meanwhile, and every one after it find the record.
	answers := func(found bool, meanwhile func()) {
		first := true
		d.Spaces.Domains(proof(func(context.Context, string, string) (bool, error) {
			if !first {
				return true, nil
			}
			first = false
			meanwhile()
			return found, nil
		}), nil)
	}

	answers(false, func() { check(t, d, ada, acme, domain, openapi.SpaceDomainCheckFound) })
	if got := check(t, d, bea, acme, domain, openapi.SpaceDomainCheckMissing); got.MissingSince != nil {
		t.Errorf("an answer from before the record was seen starts the seven days: %+v", got)
	}

	answers(true, func() { setRole(openapi.RoleAdmin) })
	if _, err := d.Spaces.CheckDomain(t.Context(), bea.Actor, acme.Id, domain.Id); !apptest.Refused(err, apierror.CodeForbidden) {
		t.Errorf("an owner no longer when the answer comes: %v", err)
	}

	pending := addDomain(t, d, ada, acme, "other.example")
	answers(true, func() {
		if err := d.Spaces.RemoveDomain(t.Context(), ada.Actor, acme.Id, pending.Id); err != nil {
			t.Error(err)
		}
	})
	if _, err := d.Spaces.CheckDomain(t.Context(), ada.Actor, acme.Id, pending.Id); !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("removed before the answer comes: %v", err)
	}
	if n := len(auditOf(t, d, ada, acme, "domain.proven")); n != 1 {
		t.Errorf("%d entries of proving, want that of the first domain", n)
	}
}

// What joining reads before it holds the lock of the space it reads again behind it.
func TestJoiningChecksTheOfferAgainBehindTheLock(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	for name, change := range map[string]string{
		"lapsed":    "update space_domains set state = 'lapsed', next_check_at = null where space_id = $1",
		"removed":   "delete from space_domains where space_id = $1",
		"deleted":   "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1",
		"suspended": "update spaces set suspended_at = now(), suspension_reason = 'reported' where id = $1",
	} {
		d.SQL(t, "delete from space_domains")
		prove(t, d, ada, acme, "example.com")
		holder := d.Database.Owner(t)
		tx, err := holder.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var pid int32
		if err := tx.QueryRow(t.Context(), "select pg_backend_pid() from spaces where id = $1 for update", acme.Id).Scan(&pid); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() {
			_, err := d.Spaces.Join(context.Background(), bob.Actor, acme.Id)
			done <- err
		}()
		apptest.Eventually(t, "bob waiting for the space", func() bool {
			return d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
		})
		if _, err := tx.Exec(t.Context(), change, acme.Id); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		if err := <-done; !apptest.Refused(err, apierror.CodeNotFound) {
			t.Errorf("%s while bob waited: %v, want not_found", name, err)
		}
		if n := d.Count(t, "select count(*) from memberships where account_id = $1", bob.AccountID); n != 0 {
			t.Fatalf("%s while bob waited: bob got in", name)
		}
		d.SQL(t, "update spaces set deleted_at = null, purge_at = null, suspended_at = null, suspension_reason = null where id = $1", acme.Id)
	}
}

func TestJoiningTwiceAtOnceMakesOneMember(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	prove(t, d, ada, acme, "example.com")
	const devices = 4
	results := make(chan error, devices)
	for range devices {
		go func() {
			_, err := d.Spaces.Join(context.Background(), bob.Actor, acme.Id)
			results <- err
		}()
	}
	joined := 0
	for range devices {
		err := <-results
		switch {
		case err == nil:
			joined++
		case !apptest.Refused(err, apierror.CodeNotFound):
			t.Errorf("joining at once: %v", err)
		}
	}
	if joined != 1 {
		t.Errorf("%d of the calls joined, want 1", joined)
	}
	if n := len(auditOf(t, d, ada, acme, "member.joined")); n != 1 {
		t.Errorf("%d entries of joining, want 1", n)
	}
}

// Joining this way knows the limits of an invitation, and nothing else of it: whether links are on is not asked.
func TestWhatElseJoiningAsksFor(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := at(t, d, "ada", "ada@owner.example"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	off := false
	if _, err := d.Spaces.Update(t.Context(), ada.Actor, acme.Id, &acme.Etag, openapi.SpaceUpdate{Settings: &openapi.SpaceSettingsUpdate{InvitationLinksEnabled: &off}}); err != nil {
		t.Fatal(err)
	}
	prove(t, d, ada, acme, "example.com")

	d.SQL(t, "update accounts set name = '' where id = $1", bob.AccountID)
	if _, err := d.Spaces.Join(t.Context(), bob.Actor, acme.Id); !apptest.Refused(err, apierror.CodeNameRequired) {
		t.Errorf("without a name: %v, want name_required", err)
	}
	d.SQL(t, "update accounts set name = 'Bob' where id = $1", bob.AccountID)

	d.SQL(t, `with others as (
			insert into spaces (id, slug, name) select gen_random_uuid(), 'other-' || n, 'Other' from generate_series(1, $2) n returning id
		)
		insert into memberships (id, space_id, account_id, role, status) select gen_random_uuid(), id, $1, 'member', 'active' from others`,
		bob.AccountID, spaces.MaxSpacesPerAccount)
	if _, err := d.Spaces.Join(t.Context(), bob.Actor, acme.Id); !apptest.Refused(err, apierror.CodeLimitReached) {
		t.Errorf("in as many spaces as an account may be: %v, want limit_reached", err)
	}
	d.SQL(t, "delete from memberships where account_id = $1", bob.AccountID)
	member := comesIn(t, d, bob, acme)

	// Another address later on ends nothing, and opens nothing of the old domain.
	d.SQL(t, "update accounts set email = 'bob@elsewhere.example' where id = $1", bob.AccountID)
	if n := d.Count(t, "select count(*) from memberships where id = $1 and status = 'active'", member.Id); n != 1 {
		t.Error("another address ended the membership")
	}
}

// Every owner hears of a lapsed domain by e-mail, unless it is settled before the message goes out.
func TestOwnersHearOfALapsedDomain(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme := d.Space(t, ada, "acme")
	lapsed, removed, again := prove(t, d, ada, acme, "lapsed.example"), prove(t, d, ada, acme, "removed.example"), prove(t, d, ada, acme, "again.example")
	for _, domain := range []openapi.SpaceDomain{lapsed, removed, again} {
		d.DNS.Clear(domain.Record.Name)
		check(t, d, ada, acme, domain, openapi.SpaceDomainCheckMissing)
		passes(t, d, domain, 7*24*time.Hour)
	}
	daily(t, d)
	if n := domainNotices(t, d); n != 3 {
		t.Fatalf("%d notices, want 3", n)
	}
	if err := d.Spaces.RemoveDomain(t.Context(), ada.Actor, acme.Id, removed.Id); err != nil {
		t.Fatal(err)
	}
	d.DNS.Set(again.Record.Name, again.Record.Value)
	check(t, d, ada, acme, again, openapi.SpaceDomainCheckFound)

	d.StartWorker(t)
	apptest.Eventually(t, "the notices worked", func() bool {
		return d.Count(t, "select count(*) from river.river_job where kind = 'owner_notice' and state <> 'completed'") == 0
	})
	mails := d.Outbox.To("ada@owner.example")
	if len(mails) != 1 || !strings.Contains(mails[0].Subject, "lapsed.example") || !strings.Contains(mails[0].Subject, "Acme") ||
		!strings.Contains(mails[0].Body, "https://app.nacho.example/s/acme/settings") {
		t.Errorf("the e-mails to the owner: %+v", mails)
	}
}

// A run that is stopped notes nothing of the lookups it broke off.
func TestAStoppedCheckNotesNothing(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada := at(t, d, "ada", "ada@owner.example")
	acme := d.Space(t, ada, "acme")
	domain := prove(t, d, ada, acme, "example.com")
	passes(t, d, domain, 24*time.Hour)
	before := getDomain(t, d, ada, acme, domain)
	ctx, stop := context.WithCancel(t.Context())
	d.Spaces.Domains(proof(func(ctx context.Context, _, _ string) (bool, error) {
		stop()
		return false, ctx.Err()
	}), nil)
	err := spaces.NewDomainCheckWorker(d.Spaces).Work(ctx, &river.Job[spaces.DomainCheckArgs]{})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("the run ended with %v, want that it was stopped", err)
	}
	if after := getDomain(t, d, ada, acme, domain); !after.LastSeenAt.Equal(*before.LastSeenAt) || after.MissingSince != nil {
		t.Errorf("a stopped run made %+v of %+v", after, before)
	}
	if n := d.Count(t, "select count(*) from space_domains where next_check_at <= now()"); n != 1 {
		t.Error("the domain is no longer due")
	}
}

// indexesOf returns which indexes the plans of work read and which tables they read whole. The plans come from
// auto_explain, because explain itself does not look into a function; all holds them, to show when a test fails.
func indexesOf(t *testing.T, d *apptest.Domain, account uuid.UUID, work func(*dbgen.Queries) error) (indexes, whole map[string]bool, all string) {
	t.Helper()
	// auto_explain takes a superuser to load; everything after that runs as the application.
	admin := testenv.Admin(t)
	admin.Name = d.Database.App.Name
	cfg, err := pgx.ParseConfig(db.DSN(admin, "nacho-test-explain"))
	if err != nil {
		t.Fatal(err)
	}
	var plans []string
	cfg.OnNotice = func(_ *pgconn.PgConn, notice *pgconn.Notice) {
		if _, plan, found := strings.Cut(notice.Message, "plan:"); found {
			plans = append(plans, plan)
		}
	}
	conn, err := pgx.ConnectConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	for _, statement := range []string{
		"load 'auto_explain'",
		"set auto_explain.log_nested_statements = on",
		"set auto_explain.log_level = notice",
		"set auto_explain.log_min_duration = 0",
		"set session authorization " + db.AppRole,
		"set nacho.account_id = '" + account.String() + "'",
	} {
		if _, err := conn.Exec(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	plans = nil
	if err := work(dbgen.New(conn)); err != nil {
		t.Fatal(err)
	}
	indexes, whole = map[string]bool{}, map[string]bool{}
	for _, plan := range plans {
		for _, found := range regexp.MustCompile(`(?:Index(?: Only)? Scan using|Bitmap Index Scan on) (\w+)`).FindAllStringSubmatch(plan, -1) {
			indexes[found[1]] = true
		}
		for _, found := range regexp.MustCompile(`Seq Scan on (\w+)`).FindAllStringSubmatch(plan, -1) {
			whole[found[1]] = true
		}
	}
	if len(plans) == 0 {
		t.Fatal("the statement left no plan")
	}
	return indexes, whole, strings.Join(plans, "\n")
}

// Everybody asks what they are offered whenever the client starts, and a proven domain looks for its accounts while the
// space is locked: neither reads all domains or all accounts of the installation.
func TestDomainsAndAccountsAreFoundByTheirIndexes(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	bob := d.Person(t, "bob")
	for _, statement := range []string{
		`insert into accounts (id, email, name) select gen_random_uuid(), 'n' || i || '@d' || i % 2000 || '.example', 'n' || i from generate_series(1, 10000) i`,
		`insert into spaces (id, slug, name, search_language) select md5('s' || i)::uuid, 's' || i, 's' || i, 'en' from generate_series(1, 1000) i`,
		`insert into space_domains (space_id, id, domain, display, value, state, proven_at, last_seen_at, next_check_at)
		 select md5('s' || i % 1000 + 1)::uuid, gen_random_uuid(), 'd' || i || '.example', 'd' || i || '.example', 'v', 'proven', now(), now(), now()
		 from generate_series(1, 5000) i`,
		// What PostgreSQL chooses a plan by; autovacuum gathers it in a real installation.
		"analyze",
	} {
		d.SQL(t, statement)
	}

	indexes, whole, plans := indexesOf(t, d, bob.AccountID, func(queries *dbgen.Queries) error {
		_, err := queries.ListJoinableSpaces(t.Context(), dbgen.ListJoinableSpacesParams{MaxRows: 10})
		return err
	})
	if !indexes["space_domains_domain_idx"] || !indexes["space_domains_display_idx"] || whole["space_domains"] {
		t.Errorf("the offers read the indexes %v and all of %v\n%s", indexes, whole, plans)
	}

	indexes, whole, plans = indexesOf(t, d, bob.AccountID, func(queries *dbgen.Queries) error {
		_, err := queries.ListAccountsOfDomain(t.Context(), dbgen.ListAccountsOfDomainParams{
			// As many as the server asks for (maxOfferAudience): for a few rows, another index would do.
			SpaceID: uuid.New(), Domain: "d1.example", Display: "d1.example", MaxRows: 10_000,
		})
		return err
	})
	if !indexes["accounts_domain_idx"] || whole["accounts"] {
		t.Errorf("the accounts of a domain read the indexes %v and all of %v\n%s", indexes, whole, plans)
	}
}
