//go:build integration

package api_test

import (
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
)

// auditLog reads one page of the audit log of the space as who; query holds the filters, already encoded.
func (a *app) auditLog(t *testing.T, who *person, space openapi.Space, query string) openapi.AuditEventList {
	t.Helper()
	return into[openapi.AuditEventList](t, a.call(t, who, http.MethodGet, spacePath(space, "/audit-events")+query, nil), http.StatusOK)
}

// auditActions reads the whole audit log as who, the newest entry first, and returns the actions.
func (a *app) auditActions(t *testing.T, who *person, space openapi.Space, query string) []string {
	t.Helper()
	var actions []string
	for _, event := range a.allAuditEvents(t, who, space, query, 100) {
		actions = append(actions, string(event.Action))
	}
	return actions
}

// allAuditEvents reads the audit log page by page to its end.
func (a *app) allAuditEvents(t *testing.T, who *person, space openapi.Space, query string, limit int) []openapi.AuditEvent {
	t.Helper()
	var events []openapi.AuditEvent
	cursor := ""
	for range 100 {
		page := a.auditLog(t, who, space, withParam(query, "limit="+strconv.Itoa(limit))+cursor)
		events = append(events, page.Items...)
		if page.NextCursor == nil {
			return events
		}
		cursor = "&cursor=" + url.QueryEscape(*page.NextCursor)
	}
	t.Fatal("the audit log does not end")
	return nil
}

func withParam(query, param string) string {
	if query == "" {
		return "?" + param
	}
	return query + "&" + param
}

// named returns the name an object of the log carries, or "(none)" when it carries none.
func named(object *openapi.AuditObject) string {
	switch {
	case object == nil:
		return "(no object)"
	case object.Name == nil:
		return "(none)"
	default:
		return *object.Name
	}
}

// entry returns the newest entry of the log with the action.
func entry(t *testing.T, events []openapi.AuditEvent, action string) openapi.AuditEvent {
	t.Helper()
	for _, event := range events {
		if string(event.Action) == action {
			return event
		}
	}
	t.Fatalf("no entry %s in the log", action)
	return openapi.AuditEvent{}
}

// The log is the owners', like the export that contains it as well; admins and members are told so, and
// whoever is no member does not learn that the space exists (docs/specification.md 3.3, 5.4).
func TestOnlyOwnersReadTheAuditLog(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia, eve := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, sam, "admin")
	a.join(t, ada, acme, mia, "member")
	globex := a.space(t, eve, "globex")

	if got := a.auditActions(t, ada, acme, ""); len(got) == 0 || got[len(got)-1] != audit.SpaceCreated {
		t.Errorf("the owner reads %v, want the log ending with the creation of the space", got)
	}
	for _, who := range []*person{sam, mia} {
		got := a.call(t, who, http.MethodGet, spacePath(acme, "/audit-events"), nil)
		if !got.failed(t, http.StatusForbidden, "forbidden") {
			t.Errorf("%s reads the audit log: status %d, body %q", who.name, got.status, got.body)
		}
	}
	if got := a.call(t, eve, http.MethodGet, spacePath(acme, "/audit-events"), nil); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("somebody outside reads the audit log: status %d, body %q", got.status, got.body)
	}

	// The owner of another space reads the log of that space and nothing of this one's, not even through
	// filters that name a member of this space or its actions.
	globexLog := a.allAuditEvents(t, eve, globex, "", 100)
	if len(globexLog) != 1 || globexLog[0].Target == nil || globexLog[0].Target.Id != globex.Id || named(globexLog[0].Target) != "Globex" {
		t.Errorf("the log of globex holds %+v, want its creation alone", globexLog)
	}
	members := into[openapi.MemberList](t, a.call(t, ada, http.MethodGet, spacePath(acme, "/members"), nil), http.StatusOK)
	for _, query := range []string{"?actor=" + members.Items[0].Id.String(), "?action=member.joined&action=member.role_changed"} {
		if got := a.auditActions(t, eve, globex, query); len(got) != 0 {
			t.Errorf("the log of globex holds %v for %s", got, query)
		}
	}
}

// An owner can tell who removed a member and when, by name and as things are now; the log names nothing
// they may not see, and reading it leaves no trace (docs/specification.md 3.15).
func TestTheAuditLogTellsWhoDidWhat(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	samMember := a.join(t, ada, acme, sam, "admin")
	miaMember := a.join(t, ada, acme, mia, "member")
	invitation := a.invite(t, ada, acme, "ben@example.com")

	main := a.mainChannel(t, ada, acme)
	said := a.say(t, mia, acme, main.Id, "out of place")
	if got := a.call(t, sam, http.MethodDelete, conversationPath(acme, main.Id, "/messages/", said.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete the message of somebody else: status %d, body %q", got.status, got.body)
	}
	// A channel Ada does not belong to, one that is gone, and one renamed since.
	secret := a.channel(t, sam, acme, "secret", object{"private": true})
	added := a.call(t, sam, http.MethodPut, conversationPath(acme, secret.Id, "/members/", miaMember.Id.String()), nil)
	if added.status != http.StatusCreated {
		t.Fatalf("add to the private channel: status %d, body %q", added.status, added.body)
	}
	gone := a.channel(t, ada, acme, "gone", nil)
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, gone.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	news := a.channel(t, ada, acme, "news", nil)
	renamed := a.call(t, ada, http.MethodPatch, conversationPath(acme, news.Id), object{"name": "headlines"}, ifMatch(news.Etag))
	if renamed.status != http.StatusOK {
		t.Fatalf("rename channel: status %d, body %q", renamed.status, renamed.body)
	}
	if got := a.call(t, ada, http.MethodDelete, memberPath(acme, miaMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}

	before := a.count(t, `select count(*) from audit_events where space_id = $1`, acme.Id)
	events := a.allAuditEvents(t, ada, acme, "", 100)
	if after := a.count(t, `select count(*) from audit_events where space_id = $1`, acme.Id); after != before {
		t.Errorf("reading the log recorded %d entries", after-before)
	}
	if len(events) != before {
		t.Errorf("the log shows %d entries, the space has %d", len(events), before)
	}
	for i := 1; i < len(events); i++ {
		if events[i].CreatedAt.After(events[i-1].CreatedAt) {
			t.Errorf("entry %d (%s) is newer than the one before it", i, events[i].Action)
		}
	}

	removed := events[0]
	if removed.Action != audit.MemberRemoved || named(removed.Actor) != "Ada" || named(removed.Target) != "Mia" ||
		removed.Target.Type != audit.TargetMember || removed.Target.Id != miaMember.Id || removed.Data["role"] != "member" {
		t.Errorf("the newest entry is %s by %s of %s with %v, want Ada removing Mia", removed.Action, named(removed.Actor), named(removed.Target), removed.Data)
	}
	if removed.CreatedAt.IsZero() || time.Since(removed.CreatedAt) > time.Minute {
		t.Errorf("Mia was removed at %v", removed.CreatedAt)
	}

	role := entry(t, events, audit.MemberRoleChanged)
	if named(role.Actor) != "Ada" || named(role.Target) != "Sam" || role.Data["from"] != "member" || role.Data["to"] != "admin" {
		t.Errorf("role change: %s changed %s with %v", named(role.Actor), named(role.Target), role.Data)
	}
	joined := entry(t, events, audit.MemberJoined)
	if named(joined.Actor) != "Mia" || named(joined.Target) != "Mia" || len(joined.Related) != 1 ||
		joined.Related[0].Type != audit.TargetInvitation || named(&joined.Related[0]) != "" || joined.Data["kind"] != "link" {
		t.Errorf("Mia joined: %+v, related %+v; want her link, which has no name", joined, joined.Related)
	}
	invited := entry(t, events, audit.InvitationCreated)
	if invited.Target.Id != invitation.Id || named(invited.Target) != "ben@example.com" || invited.Data["kind"] != "email" {
		t.Errorf("invitation by email: %s with %v", named(invited.Target), invited.Data)
	}

	deleted := entry(t, events, audit.MessageDeleted)
	if named(deleted.Actor) != "Sam" || deleted.Target.Id != said.Id || named(deleted.Target) != "" ||
		deleted.Target.ConversationId == nil || *deleted.Target.ConversationId != main.Id {
		t.Errorf("deleted message: %s deleted %+v", named(deleted.Actor), deleted.Target)
	}
	if len(deleted.Related) != 2 || named(&deleted.Related[0]) != "Mia" || deleted.Related[0].Id != miaMember.Id ||
		deleted.Related[1].Type != audit.TargetConversation || named(&deleted.Related[1]) != main.Name {
		t.Errorf("the deleted message names %+v, want its author and its channel", deleted.Related)
	}

	created := map[string]openapi.AuditEvent{}
	for _, event := range events {
		if event.Action == audit.ChannelCreated {
			created[event.Target.Id.String()] = event
		}
	}
	if got := created[secret.Id.String()]; got.Target == nil || got.Target.Name != nil || got.Data["kind"] != "private" || named(got.Actor) != "Sam" {
		t.Errorf("the private channel Ada is not in appears as %+v, want by its id only", got.Target)
	}
	if got := created[gone.Id.String()]; got.Target == nil || got.Target.Name != nil {
		t.Errorf("the deleted channel appears as %+v, want by its id only", got.Target)
	}
	if got := created[news.Id.String()]; named(got.Target) != "headlines" {
		t.Errorf("the renamed channel appears as %q, want its name as it is now", named(got.Target))
	}
	addedToSecret := entry(t, events, audit.ChannelMemberAdded)
	if addedToSecret.Target.Id != secret.Id || addedToSecret.Target.Name != nil || len(addedToSecret.Related) != 1 || named(&addedToSecret.Related[0]) != "Mia" {
		t.Errorf("adding Mia to the private channel: %+v, related %+v", addedToSecret.Target, addedToSecret.Related)
	}

	// Sam belongs to the private channel and the log names it for him once he is an owner.
	a.call(t, ada, http.MethodPatch, memberPath(acme, samMember.Id), object{"role": "owner"})
	forSam := a.allAuditEvents(t, sam, acme, "?action=channel.created", 100)
	for _, event := range forSam {
		if event.Target.Id == secret.Id && named(event.Target) != "secret" {
			t.Errorf("Sam sees the private channel he is in as %q", named(event.Target))
		}
	}
}

// Whoever deleted their account appears as a member without a name, the way messages show them; the
// system acting appears as nobody (docs/specification.md 5.6).
func TestTheAuditLogNamesADeletedAccountByNoName(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, mia := a.person(t, "ada"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	miaMember := a.join(t, ada, acme, mia, "member")
	if got := a.deleteAccount(t, mia, mia.email); got.status != http.StatusNoContent {
		t.Fatalf("delete account: status %d, body %q", got.status, got.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatal(err)
	}
	left := entry(t, a.allAuditEvents(t, ada, acme, "", 100), audit.MemberLeft)
	if left.Actor == nil || left.Actor.Id != miaMember.Id || named(left.Actor) != "" || named(left.Target) != "" ||
		left.Data["reason"] != "account_deleted" {
		t.Errorf("the deleted account left: actor %+v, target %+v, data %v", left.Actor, left.Target, left.Data)
	}
}

// An invitation by email carries its address only while it is open, as in the list of invitations: a used
// one would tie the member who used it to the address, even once their account is deleted and the member is
// anonymous (docs/specification.md 3.15, 5.6).
func TestTheAuditLogNamesAnInvitationByItsAddressOnlyWhileItIsOpen(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	open := a.invite(t, ada, acme, "ben@example.com")
	revoked := a.invite(t, ada, acme, "carl@example.com")
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/invitations/", revoked.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("revoke: status %d, body %q", got.status, got.body)
	}
	used := a.invite(t, ada, acme, "dora@example.com")
	a.sql(t, "update invitations set uses = 1 where id = $1", used.Id)
	expired := a.invite(t, ada, acme, "eve@example.com")
	a.sql(t, "update invitations set expires_at = now() - interval '1 minute' where id = $1", expired.Id)

	names := map[uuid.UUID]string{}
	for _, event := range a.allAuditEvents(t, ada, acme, "?action=invitation.created&action=invitation.revoked", 100) {
		names[event.Target.Id] = named(event.Target)
	}
	want := map[uuid.UUID]string{open.Id: "ben@example.com", revoked.Id: "(none)", used.Id: "(none)", expired.Id: "(none)"}
	if !maps.Equal(names, want) {
		t.Errorf("invitations are named %v, want %v", names, want)
	}
}

// Each filter narrows the log, and they narrow it together; since includes its moment and until excludes
// it, as in the search.
func TestTheAuditLogFilters(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, sam, mia := a.person(t, "ada"), a.person(t, "sam"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	samMember := a.join(t, ada, acme, sam, "admin")
	miaMember := a.join(t, sam, acme, mia, "member")
	if got := a.call(t, sam, http.MethodDelete, memberPath(acme, miaMember.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("remove: status %d, body %q", got.status, got.body)
	}
	all := a.auditActions(t, ada, acme, "")

	if got := a.auditActions(t, ada, acme, "?action=member.removed"); !slices.Equal(got, []string{audit.MemberRemoved}) {
		t.Errorf("one action: %v", got)
	}
	if got := a.auditActions(t, ada, acme, "?action=member.removed&action=member.role_changed&action=member.removed"); !slices.Equal(got, []string{audit.MemberRemoved, audit.MemberRoleChanged}) {
		t.Errorf("two actions: %v", got)
	}
	bySam := a.allAuditEvents(t, ada, acme, "?actor="+samMember.Id.String(), 100)
	for _, event := range bySam {
		if event.Actor == nil || event.Actor.Id != samMember.Id {
			t.Errorf("filtered by Sam, the log holds %s by %+v", event.Action, event.Actor)
		}
	}
	// Sam joined, invited Mia with a link and removed her.
	if len(bySam) != 3 {
		t.Errorf("Sam did %d things, want 3", len(bySam))
	}
	if got := a.auditActions(t, ada, acme, "?actor="+samMember.Id.String()+"&action=member.removed"); !slices.Equal(got, []string{audit.MemberRemoved}) {
		t.Errorf("Sam's removals: %v", got)
	}
	// An action this server does not know yet matches nothing: a newer client may ask for it during a rollout.
	if got := a.auditActions(t, ada, acme, "?action=space.vanished&action=member.removed"); !slices.Equal(got, []string{audit.MemberRemoved}) {
		t.Errorf("with an action the server does not know: %v", got)
	}
	if got := a.auditActions(t, ada, acme, "?action=space.vanished"); len(got) != 0 {
		t.Errorf("only an action the server does not know: %v, want nothing", got)
	}

	// One entry a month, oldest first, on the first of the month at midnight UTC.
	months := len(all)
	a.sql(t, `update audit_events e set created_at = timestamptz '2026-01-01 00:00:00+00' + (n.rank - 1)::integer * interval '1 month'
		from (select id, row_number() over (order by created_at, id) as rank from audit_events where space_id = $1) n
		where e.space_id = $1 and e.id = n.id`, acme.Id)
	in := func(query string) int { return len(a.auditActions(t, ada, acme, query)) }
	for query, want := range map[string]int{
		"?since=2026-01-01T00:00:00Z":                                   months,
		"?since=2026-01-01T00:00:00.000001Z":                            months - 1,
		"?until=2026-02-01T00:00:00Z":                                   1,
		"?since=2026-02-01T00:00:00Z&until=2026-04-01T00:00:00Z":        2,
		"?since=2026-02-01T01:00:00%2B01:00&until=2026-03-01T00:00:00Z": 1,
		"?until=2026-01-01T00:00:00Z":                                   0,
		"?since=2126-01-01T00:00:00Z":                                   0,
		"?since=2026-01-01T00:00:00Z&action=space.created":              1,
	} {
		if got := in(query); got != want {
			t.Errorf("%s: %d entries, want %d", query, got, want)
		}
	}

	for query, field := range map[string]string{
		"?action=member.removed&action=": "action",
		"?action=Space.Created":          "action",
		"?action=space":                  "action",
		"?action=" + strings.Repeat("a", 32) + "." + strings.Repeat("b", 32): "action",
		"?" + strings.Repeat("&action=space.created", 51)[1:]:                "action",
		"?since=0000-01-01T00:00:00Z":                                        "since",
		"?until=0000-01-01T00:00:00Z":                                        "until",
		"?cursor=e30":                                                        "cursor",
		"?cursor=" + strings.Repeat("a", 9):                                  "cursor",
		"?limit=101":                                                         "limit",
	} {
		got := a.call(t, ada, http.MethodGet, spacePath(acme, "/audit-events")+query, nil)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Contains(got.fields(t), field+": invalid") {
			t.Errorf("%s: status %d, body %q, want %s invalid", query, got.status, got.body, field)
		}
	}
	for _, query := range []string{"?since=yesterday", "?actor=sam"} {
		if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/audit-events")+query, nil); !got.failed(t, http.StatusBadRequest, "invalid_request") {
			t.Errorf("%s: status %d, body %q", query, got.status, got.body)
		}
	}
	// Whoever names a member of another space finds nothing, and learns nothing about it.
	if got := a.auditActions(t, ada, acme, "?actor="+uuid.NewString()); len(got) != 0 {
		t.Errorf("an unknown actor did %v", got)
	}
}

// Paging through the log is stable while new entries arrive: they come on top, and no later page repeats
// or skips one, also among entries of the same moment.
func TestPagingTheAuditLogIsStableWhileEntriesArrive(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	for i := range 6 {
		a.channel(t, ada, acme, "channel-"+strconv.Itoa(i), nil)
	}
	// The second and third entry share their moment, as entries of one transaction do: a page of two ends
	// between them. The others follow a minute apart, all of them before what is recorded from now on.
	a.sql(t, `update audit_events e set created_at = case
			when r.rank = 1 then now() - interval '1 hour'
			when r.rank in (2, 3) then now() - interval '2 hours'
			else now() - interval '2 hours' - r.rank::integer * interval '1 minute' end
		from (select id, row_number() over (order by created_at desc, id desc) as rank from audit_events where space_id = $1) r
		where e.space_id = $1 and e.id = r.id`, acme.Id)
	want := a.allAuditEvents(t, ada, acme, "", 100)

	var got []openapi.AuditEvent
	cursor := ""
	for i := 0; ; i++ {
		page := a.auditLog(t, ada, acme, "?limit=2"+cursor)
		got = append(got, page.Items...)
		if page.NextCursor == nil {
			break
		}
		cursor = "&cursor=" + url.QueryEscape(*page.NextCursor)
		// Somebody keeps changing the space while the owner reads.
		a.channel(t, ada, acme, "later-"+strconv.Itoa(i), nil)
	}
	ids := func(events []openapi.AuditEvent) []uuid.UUID {
		list := make([]uuid.UUID, len(events))
		for i, event := range events {
			list[i] = event.Id
		}
		return list
	}
	if !slices.Equal(ids(got), ids(want)) {
		t.Errorf("paged by two while entries arrived: %v, want %v", ids(got), ids(want))
	}
	if first := a.auditLog(t, ada, acme, "?limit=1"); first.Items[0].Action != audit.ChannelCreated || !strings.HasPrefix(named(first.Items[0].Target), "later-") {
		t.Errorf("the newest entry is %s of %s, want a channel created while paging", first.Items[0].Action, named(first.Items[0].Target))
	}
}
