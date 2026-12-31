//go:build integration

package api_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
)

// settles changes the profile of who, based on what it says right now.
func (a *app) settles(t *testing.T, who *person, change object) openapi.Account {
	t.Helper()
	now, _ := a.account(t, who)
	return into[openapi.Account](t, a.call(t, who, http.MethodPatch, "/api/v1/account", change, ifMatch(now.Etag)), http.StatusOK)
}

// reads says that who has read a conversation up to seq.
func (a *app) reads(t *testing.T, who *person, space openapi.Space, conversation uuid.UUID, seq int64) {
	t.Helper()
	if got := a.readState(t, who, space, conversation, seq); got.status != http.StatusOK {
		t.Fatalf("reading: status %d, body %q", got.status, got.body)
	}
}

// digestsDue returns when the e-mails that wait for a member are due, the next one first.
func (a *app) digestsDue(t *testing.T, member uuid.UUID) []time.Time {
	t.Helper()
	return a.jobsDue(t, "notification_digest", member)
}

// jobsDue returns when the jobs of a kind that wait for a member are due, the next one first.
func (a *app) jobsDue(t *testing.T, kind string, member uuid.UUID) []time.Time {
	t.Helper()
	rows, err := a.Owner(t).Query(t.Context(),
		"select scheduled_at from river.river_job where kind = $1 and state = 'scheduled' and args->>'memberId' = $2 order by scheduled_at", kind, member.String())
	if err != nil {
		t.Fatal(err)
	}
	times, err := pgx.CollectRows(rows, pgx.RowTo[time.Time])
	if err != nil {
		t.Fatal(err)
	}
	return times
}

// around reports whether a moment is so far from now, give or take a minute.
func around(at *time.Time, ahead time.Duration) bool {
	if at == nil {
		return false
	}
	off := time.Until(*at) - ahead
	return off < time.Minute && off > -time.Minute
}

func TestTheTimeZoneIsTheBrowsersUntilThePersonChooses(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	zone := func(account openapi.Account) (string, bool) {
		if account.TimeZone == nil {
			return "", *account.TimeZoneChosen
		}
		return *account.TimeZone, *account.TimeZoneChosen
	}
	account, _ := a.account(t, ada)
	if name, chosen := zone(account); name != "" || chosen {
		t.Fatalf("a new account is in %q, chosen %v", name, chosen)
	}
	for _, browser := range []string{"Europe/Berlin", "America/New_York"} {
		if name, chosen := zone(a.settles(t, ada, object{"timeZone": browser, "timeZoneChosen": false})); name != browser || chosen {
			t.Errorf("the browser is in %s, the account in %q, chosen %v", browser, name, chosen)
		}
	}
	chosen := a.settles(t, ada, object{"timeZone": "Asia/Tokyo"})
	if name, byHand := zone(chosen); name != "Asia/Tokyo" || !byHand {
		t.Fatalf("after choosing: %q, chosen %v", name, byHand)
	}
	// From now on the browser's zone changes nothing, not even the version.
	if kept := a.settles(t, ada, object{"timeZone": "Europe/Berlin", "timeZoneChosen": false}); *kept.TimeZone != "Asia/Tokyo" || kept.Etag != chosen.Etag {
		t.Errorf("the browser replaced the chosen zone: %q, etag %s before %s", *kept.TimeZone, kept.Etag, chosen.Etag)
	}
	for name, value := range map[string]string{"empty": "", "the server's": "Local", "unknown": "Mars/Olympus", "a path": "../etc/passwd"} {
		got := a.call(t, ada, http.MethodPatch, "/api/v1/account", object{"timeZone": value}, ifMatch(chosen.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{"timeZone: invalid"}) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
}

func TestAPauseIsSetEndedAndHeardOnEveryDevice(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	l := a.startRealtime(t)
	adaTab, bobTab, bobPhone := l.open(t, ada), l.open(t, bob), l.open(t, bob)
	heard := func() {
		t.Helper()
		bobTab.hears(t, "quiet.changed")
		bobPhone.hears(t, "quiet.changed")
	}

	account, _ := a.account(t, bob)
	if account.PausedUntil != nil || account.QuietTime.Until != nil || account.QuietTime.EndedAt != nil || account.WorkingHours.Enabled {
		t.Fatalf("a new account: %+v, working hours %+v", account.QuietTime, account.WorkingHours)
	}
	paused := a.settles(t, bob, object{"pauseFor": "one_hour"})
	if !around(paused.PausedUntil, time.Hour) || !around(paused.QuietTime.Until, time.Hour) || *paused.QuietTime.Reason != openapi.QuietReasonPaused {
		t.Fatalf("paused for an hour: until %v, %+v", paused.PausedUntil, paused.QuietTime)
	}
	heard()
	// An end of one's own takes the place of the one before, and null ends it.
	until := time.Now().Add(5 * 24 * time.Hour).UTC().Truncate(time.Second)
	if own := a.settles(t, bob, object{"pausedUntil": until}); own.PausedUntil == nil || !own.PausedUntil.Equal(until) {
		t.Errorf("paused until %v, want %v", own.PausedUntil, until)
	}
	heard()
	resumed := a.settles(t, bob, object{"pausedUntil": nil})
	if resumed.PausedUntil != nil || resumed.QuietTime.Until != nil || !around(resumed.QuietTime.EndedAt, 0) {
		t.Errorf("after resuming: until %v, %+v", resumed.PausedUntil, resumed.QuietTime)
	}
	heard()
	// A change of something else, and one that changes nothing, are no news to the devices.
	a.settles(t, bob, object{"emojiSkinTone": "dark"})
	a.settles(t, bob, object{"pausedUntil": nil})
	l.quiet(t, adaTab, bobTab, bobPhone)

	latest, _ := a.account(t, bob)
	for name, test := range map[string]struct {
		change object
		field  string
	}{
		"a pause in the past":           {object{"pausedUntil": time.Now().Add(-time.Minute)}, "pausedUntil: invalid"},
		"a pause of more than a month":  {object{"pausedUntil": time.Now().Add(31 * 24 * time.Hour)}, "pausedUntil: invalid"},
		"an end that is no time":        {object{"pausedUntil": "tomorrow"}, "pausedUntil: invalid"},
		"a pause nobody offers":         {object{"pauseFor": "forever"}, "pauseFor: invalid"},
		"two ends":                      {object{"pauseFor": "one_hour", "pausedUntil": until}, "pausedUntil: not_allowed"},
		"no weekday":                    {object{"timeZone": "UTC", "workingHours": object{"weekdays": []string{}}}, "workingHours.weekdays: required"},
		"a weekday that is none":        {object{"timeZone": "UTC", "workingHours": object{"weekdays": []string{"monday", "someday"}}}, "workingHours.weekdays[1]: invalid"},
		"too many weekdays":             {object{"timeZone": "UTC", "workingHours": object{"weekdays": slices.Repeat([]string{"monday"}, 8)}}, "workingHours.weekdays: too_long"},
		"a beginning that is no time":   {object{"timeZone": "UTC", "workingHours": object{"from": "9:00"}}, "workingHours.from: invalid"},
		"an end of the day after":       {object{"timeZone": "UTC", "workingHours": object{"to": "24:00"}}, "workingHours.to: invalid"},
		"working hours without a clock": {object{"workingHours": object{"enabled": true}}, "timeZone: required"},
	} {
		got := a.call(t, bob, http.MethodPatch, "/api/v1/account", test.change, ifMatch(latest.Etag))
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{test.field}) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if after, _ := a.account(t, bob); after.Etag != latest.Etag {
		t.Error("a refused change was saved")
	}
}

func TestWorkingHoursAreSavedAndCanBePassedOver(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	// Working hours that ended an hour ago, on the clocks of UTC, whenever the test runs: only today.
	now := time.Now().UTC()
	today := strings.ToLower(now.Weekday().String())
	from, to := now.Add(-3*time.Hour).Format("15:04"), now.Add(-time.Hour).Format("15:04")
	if now.Hour() < 4 {
		// The span began yesterday.
		today = strings.ToLower(now.Add(-3 * time.Hour).Weekday().String())
	}
	hours := object{"enabled": true, "weekdays": []string{today}, "from": from, "to": to}
	set := a.settles(t, ada, object{"timeZone": "UTC", "workingHours": hours})
	if !set.WorkingHours.Enabled || set.WorkingHours.From != from || set.WorkingHours.To != to || len(set.WorkingHours.Weekdays) != 1 {
		t.Fatalf("working hours %+v, want %v", set.WorkingHours, hours)
	}
	if state := set.QuietTime; state.Until == nil || *state.Reason != openapi.QuietReasonWorkingHours || set.PausedUntil != nil {
		t.Fatalf("after the working hours: %+v", state)
	}
	anyway := a.settles(t, ada, object{"notifyAnyway": true})
	if state := anyway.QuietTime; state.Until != nil || !state.NotifyAnyway || state.BeginsAt == nil || !around(state.EndedAt, 0) {
		t.Errorf("notified anyway: %+v", state)
	}
	if state := a.settles(t, ada, object{"notifyAnyway": false}).QuietTime; state.Until == nil || state.NotifyAnyway {
		t.Errorf("taken back: %+v", state)
	}
	// Only what the request names changes; each weekday counts once, Monday first.
	some := a.settles(t, ada, object{"workingHours": object{"weekdays": []string{"sunday", "monday", "sunday"}}}).WorkingHours
	if !some.Enabled || some.From != from || !slices.Equal(some.Weekdays, []openapi.Weekday{openapi.Monday, openapi.Sunday}) {
		t.Errorf("after other weekdays: %+v", some)
	}
	if off := a.settles(t, ada, object{"workingHours": object{"enabled": false}}); off.QuietTime.Until != nil || off.WorkingHours.From != from {
		t.Errorf("switched off: %+v, %+v", off.QuietTime, off.WorkingHours)
	}

	// The export names what the account has set.
	a.settles(t, ada, object{"workingHours": hours, "notifyAnyway": true})
	a.settles(t, ada, object{"pauseFor": "two_hours"})
	exported := a.call(t, ada, http.MethodGet, "/api/v1/account/export", nil)
	var export struct {
		Account openapi.ExportedAccount `json:"account"`
	}
	if err := json.Unmarshal(exported.body, &export); err != nil || exported.status != http.StatusOK {
		t.Fatalf("export: status %d, %v", exported.status, err)
	}
	if got := export.Account; got.TimeZone == nil || *got.TimeZone != "UTC" || got.WorkingHours.From != from || !around(got.PausedUntil, 2*time.Hour) {
		t.Errorf("exported: zone %v, hours %+v, paused until %v", got.TimeZone, got.WorkingHours, got.PausedUntil)
	} else if !got.TimeZoneChosen || got.NotifyAnywayUntil == nil || got.QuietTimeEndedAt == nil {
		t.Errorf("exported: zone chosen %v, notified anyway until %v, last ended %v", got.TimeZoneChosen, got.NotifyAnywayUntil, got.QuietTimeEndedAt)
	}
}

// While an account is quiet, no channel says anything, whoever writes and however: the counters do. The e-mail comes
// after the end, about what is still unread then.
func TestAQuietAccountIsLeftAloneAndMissesNothing(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	cyMember := a.join(t, ada, acme, cy, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	direct := into[openapi.Conversation](t, a.call(t, ada, http.MethodPost, spacePath(acme, "/direct-conversations"),
		object{"memberIds": []uuid.UUID{bobMember.Id}}), http.StatusCreated)
	for who, name := range map[*person]string{bob: "laptop", cy: "cy-laptop"} {
		into[openapi.PushSubscription](t, a.call(t, who, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.Endpoint(name)}), http.StatusOK)
	}
	earlyIn(chat.DigestDelay, 20*time.Second)
	a.settles(t, bob, object{"pauseFor": "two_hours"})
	first := a.say(t, ada, acme, direct.Id, "psst")
	// Not even an urgent message that asks to be acknowledged (specification 3.7).
	urgent := into[openapi.Message](t, a.call(t, ada, http.MethodPost, conversationPath(acme, direct.Id, "/messages"),
		object{"clientId": uuid.NewString(), "body": "now!", "priority": "urgent", "acknowledgementRequested": true}), http.StatusCreated)
	second := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" and <@channel>, read this")
	a.told(t)
	eventually(t, "the push for cy", func() bool { return a.pushes.Pushed("cy-laptop") == 1 })
	if got := a.pushes.Pushed("laptop"); got != 0 {
		t.Errorf("bob was woken %d times while he had paused", got)
	}
	if n := a.count(t, "select count(*) from river.river_job where kind = 'push_wake' and args->>'accountId' = $1", bob.id.String()); n != 0 {
		t.Errorf("%d pushes queued for bob, who has paused", n)
	}
	// The counters know all of them.
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{first.Id: openapi.NotificationKindDirect, urgent.Id: openapi.NotificationKindDirect, second.Id: openapi.NotificationKindMention})
	// One job waits for the end of the pause; cy's comes after the usual time.
	if times := a.digestsDue(t, bobMember.Id); len(times) != 1 || !around(&times[0], 2*time.Hour) {
		t.Errorf("bob's e-mail is due at %v, want at the end of the pause", times)
	}
	if times := a.digestsDue(t, cyMember.Id); len(times) != 1 || !around(&times[0], chat.DigestDelay) {
		t.Errorf("cy's e-mail is due at %v, want after %s", times, chat.DigestDelay)
	}

	// A job from before the pause moves itself to its end and claims nothing.
	a.age(t, acme, "16 minutes")
	var snooze *rivertype.JobSnoozeError
	if err := a.digest(t, acme, bobMember.Id); !errors.As(err, &snooze) || snooze.Duration < 119*time.Minute || snooze.Duration > 2*time.Hour {
		t.Fatalf("during the pause the job returned %v, want it to wait for its end", err)
	}
	if n := a.count(t, "select count(*) from notifications where mail_claim is not null"); n != 0 {
		t.Errorf("%d notifications claimed during the pause", n)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Fatalf("%d e-mails during the pause", len(got))
	}

	// Whoever ends the pause early gets the usual time to read, then the e-mail.
	a.settles(t, bob, object{"pausedUntil": nil})
	if times := a.digestsDue(t, bobMember.Id); len(times) != 2 || !around(&times[0], chat.DigestDelay) {
		t.Errorf("after resuming bob's e-mails are due at %v, want one after %s", times, chat.DigestDelay)
	}
	if got := a.pushes.Pushed("laptop"); got != 0 {
		t.Errorf("bob was woken %d times for what came during the pause", got)
	}
	a.reads(t, bob, acme, direct.Id, urgent.Seq)
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	letter := a.mails(t, bob.email, 1)[0]
	if !strings.Contains(letter.Body, "– #"+general.Name+": 1 mention\n") || strings.Contains(letter.Body, "Ada") {
		t.Errorf("the e-mail does not list what is unread, and only that:\n%s", letter.Body)
	}
	// From now on bob hears of what is new, and only of that.
	a.say(t, ada, acme, direct.Id, "still there?")
	a.told(t)
	eventually(t, "the push for bob", func() bool { return a.pushes.Pushed("laptop") == 1 })
}

// Whoever replaces a pause with a shorter one gets the e-mail at the end of that one, not before the usual time to read; a
// longer one moves nothing forward.
func TestAShorterPauseBringsTheEmailForward(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	earlyIn(chat.DigestDelay, 20*time.Second)
	a.settles(t, bob, object{"pauseFor": "two_hours"})
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" hello")
	a.told(t)
	for _, step := range []struct {
		name   string
		change object
		want   []time.Duration
	}{
		{"half an hour", object{"pauseFor": "thirty_minutes"}, []time.Duration{30 * time.Minute, 2 * time.Hour}},
		{"longer again", object{"pauseFor": "one_hour"}, []time.Duration{30 * time.Minute, 2 * time.Hour}},
		{"five minutes", object{"pausedUntil": time.Now().Add(5 * time.Minute)}, []time.Duration{chat.DigestDelay, 30 * time.Minute, 2 * time.Hour}},
	} {
		if account := a.settles(t, bob, step.change); account.QuietTime.Until == nil {
			t.Fatalf("%s: not quiet any more: %+v", step.name, account.QuietTime)
		}
		times := a.digestsDue(t, bobMember.Id)
		if !slices.EqualFunc(times, step.want, func(at time.Time, ahead time.Duration) bool { return around(&at, ahead) }) {
			t.Errorf("%s: e-mails are due at %v, want them after %v", step.name, times, step.want)
		}
	}
	// The one due first may come while a longer pause runs: it waits for the end of that.
	a.settles(t, bob, object{"pauseFor": "one_hour"})
	a.age(t, acme, "16 minutes")
	var snooze *rivertype.JobSnoozeError
	if err := a.digest(t, acme, bobMember.Id); !errors.As(err, &snooze) || snooze.Duration < 59*time.Minute || snooze.Duration > time.Hour {
		t.Errorf("during the longer pause the job returned %v, want it to wait for its end", err)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Errorf("%d e-mails during the pause", len(got))
	}
}

// Somebody who pauses at their desk hears nothing there either: what comes then waits for the e-mail as well, and who is
// at a browser when it is due still gets none.
func TestWhatComesDuringAPauseWaitsForTheEmailAlsoAtABrowser(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy")
	acme := a.space(t, ada, "acme")
	bobMember, cyMember := a.join(t, ada, acme, bob, "member"), a.join(t, ada, acme, cy, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	for _, who := range []*person{bob, cy} {
		a.settles(t, who, object{"pauseFor": "one_hour"})
	}
	a.presence.Set(bobMember.Id, openapi.Online)
	a.presence.Set(cyMember.Id, openapi.Online)
	a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" "+mention(cyMember.Id)+" hello")
	a.told(t)
	a.age(t, acme, "2 hours")
	for _, who := range []*person{bob, cy} {
		a.settles(t, who, object{"pausedUntil": nil})
	}
	a.presence.Set(bobMember.Id, openapi.Offline)
	for _, member := range []uuid.UUID{bobMember.Id, cyMember.Id} {
		if err := a.digest(t, acme, member); err != nil {
			t.Fatal(err)
		}
	}
	a.mails(t, bob.email, 1)
	if got := a.outbox.To(cy.email); len(got) != 0 {
		t.Errorf("%d e-mails although cy is at a browser", len(got))
	}
}

// A keyword breaks through a pause no more than a mention does (docs/specification.md 3.14): nobody is woken, and the
// e-mail waits for the end of the pause, for who was at a browser as well as for who was not.
func TestAKeywordWaitsForTheEndOfAPause(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, cy, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cy"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	members := map[*person]uuid.UUID{}
	for who, laptop := range map[*person]string{bob: "bob-laptop", cy: "cy-laptop", eve: "eve-laptop"} {
		members[who] = a.join(t, ada, acme, who, "member").Id
		into[openapi.PushSubscription](t, a.call(t, who, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.Endpoint(laptop)}), http.StatusOK)
		a.listen(t, who, acme, "invoice")
	}
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	earlyIn(chat.DigestDelay, 20*time.Second)
	// bob is at a browser and cy is not; eve has not paused.
	a.presence.Set(members[bob], openapi.Online)
	for _, who := range []*person{bob, cy} {
		a.settles(t, who, object{"pauseFor": "two_hours"})
	}
	root := a.say(t, ada, acme, general.Id, "the invoice is here")
	reply := into[openapi.Message](t, a.call(t, ada, http.MethodPost, messagePath(acme, general.Id, root.Id)+"/replies",
		object{"clientId": uuid.New(), "body": "another invoice"}), http.StatusCreated)
	a.told(t)
	eventually(t, "the push for eve", func() bool { return a.pushes.Pushed("eve-laptop") > 0 })
	for _, who := range []*person{bob, cy, eve} {
		a.hears(t, who, map[uuid.UUID]openapi.NotificationKind{root.Id: openapi.NotificationKindKeyword, reply.Id: openapi.NotificationKindKeyword})
	}
	for who, laptop := range map[*person]string{bob: "bob-laptop", cy: "cy-laptop"} {
		if n := a.count(t, "select count(*) from river.river_job where kind = 'push_wake' and args->>'accountId' = $1", who.id.String()); n != 0 || a.pushes.Pushed(laptop) != 0 {
			t.Errorf("%s has paused: %d pushes queued, %d sent", who.email, n, a.pushes.Pushed(laptop))
		}
		if times := a.digestsDue(t, members[who]); len(times) != 1 || !around(&times[0], 2*time.Hour) {
			t.Errorf("the e-mail of %s is due at %v, want at the end of the pause", who.email, times)
		}
	}
	if times := a.digestsDue(t, members[eve]); len(times) != 1 || !around(&times[0], chat.DigestDelay) {
		t.Errorf("the e-mail of eve is due at %v, want after %s", times, chat.DigestDelay)
	}

	// Once the pause is over, the e-mail says what is still unread, to bob too, who has left the browser by then.
	a.age(t, acme, "16 minutes")
	a.presence.Set(members[bob], openapi.Offline)
	for _, who := range []*person{bob, cy} {
		a.settles(t, who, object{"pausedUntil": nil})
		if err := a.digest(t, acme, members[who]); err != nil {
			t.Fatal(err)
		}
		if letter := a.mails(t, who.email, 1)[0]; !strings.Contains(letter.Body, "2 messages with keywords") {
			t.Errorf("the e-mail to %s does not count the messages with a keyword:\n%s", who.email, letter.Body)
		}
	}
}

// What was read before the end of the pause goes into no e-mail.
func TestWhatIsReadDuringAPauseIsNotSaidByEmail(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	a.startWorker(t)
	general := a.mainChannel(t, ada, acme)
	a.settles(t, bob, object{"pauseFor": "tomorrow"})
	message := a.say(t, ada, acme, general.Id, mention(bobMember.Id)+" hello")
	a.told(t)
	a.reads(t, bob, acme, general.Id, message.Seq)
	a.settles(t, bob, object{"pausedUntil": nil})
	a.age(t, acme, "1 day")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if got := a.outbox.To(bob.email); len(got) != 0 {
		t.Errorf("%d e-mails about what bob has read", len(got))
	}
}

// reminderJobs returns when the jobs that remind a member are due, the next one first; those that run or are done are not
// among them.
func (a *app) reminderJobs(t *testing.T, member uuid.UUID) []time.Time {
	t.Helper()
	return a.jobsDue(t, "saved_message_reminder", member)
}

// remindersWait waits until the jobs of so many reminders have found the account quiet and moved themselves.
func (a *app) remindersWait(t *testing.T, member uuid.UUID, jobs int) {
	t.Helper()
	eventually(t, "the reminders waiting for the end of the quiet time", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'saved_message_reminder' and state = 'scheduled' and metadata ? 'snoozes' and args->>'memberId' = $1",
			member.String()) == jobs
	})
}

// comesNow lets the time of the jobs that remind a member come which are due within a span.
func (a *app) comesNow(t *testing.T, member uuid.UUID, within time.Duration) {
	t.Helper()
	a.sql(t, `update river.river_job set scheduled_at = now(), state = 'available'
		where kind = 'saved_message_reminder' and state = 'scheduled' and args->>'memberId' = $1 and scheduled_at < now() + $2::interval`,
		member.String(), within.String())
}

// remindersDone waits until no job that reminds a member is about to run.
func (a *app) remindersDone(t *testing.T, member uuid.UUID) {
	t.Helper()
	eventually(t, "the jobs of the reminders", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'saved_message_reminder' and state not in ('scheduled', 'completed', 'discarded') and args->>'memberId' = $1",
			member.String()) == 0
	})
}

// A reminder that falls due during a pause waits for its end. Until then the entry counts as due, and no channel says
// anything. Whoever resumes gets it at once, through every channel, as something new; what they changed or removed in the
// meantime does not come.
func TestAReminderWaitsForTheEndOfAPause(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	into[openapi.PushSubscription](t, a.call(t, bob, http.MethodPut, pushSubscriptionPath, object{"endpoint": a.pushes.Endpoint("laptop")}), http.StatusOK)
	kept, moved, done := a.say(t, ada, acme, general.Id, "keep"), a.say(t, ada, acme, general.Id, "move"), a.say(t, ada, acme, general.Id, "done")
	a.reads(t, bob, acme, general.Id, done.Seq)
	l := a.startRealtime(t)
	bobTab := l.open(t, bob)
	entries := map[uuid.UUID]openapi.SavedMessage{}
	for _, message := range []openapi.Message{kept, moved, done} {
		entries[message.Id] = a.saves(t, bob, acme, message.Id, object{"remindAt": time.Now().Add(time.Hour)})
		bobTab.hears(t, "saved.changed")
	}
	earlyIn(chat.DigestDelay, 20*time.Second)
	until := *a.settles(t, bob, object{"pauseFor": "two_hours"}).QuietTime.Until
	bobTab.hears(t, "quiet.changed")
	a.startWorker(t)
	a.comesDue(t)
	a.remindersWait(t, bobMember.Id, 3)
	// The counters go on: the page asks for the entries, which are due.
	bobTab.hears(t, "saved.changed", "saved.changed", "saved.changed")
	l.quiet(t, bobTab)
	if got := a.savedOf(t, bob, acme, "?due=true"); len(got.Items) != 3 {
		t.Errorf("due during the pause are %+v, want all three", got.Items)
	}
	silent := func(when string) {
		t.Helper()
		if n := a.count(t, "select count(*) from notifications"); n != 0 {
			t.Errorf("%s: %d reminders stored", when, n)
		}
		if n := a.count(t, "select count(*) from river.river_job where kind in ('push_wake', 'notification_digest')"); n != 0 || a.pushes.Pushed("laptop") != 0 {
			t.Errorf("%s: %d pushes and e-mails queued, bob woken %d times", when, n, a.pushes.Pushed("laptop"))
		}
	}
	silent("during the pause")
	// A little longer than the pause, for the pods whose clock is behind.
	for _, at := range a.reminderJobs(t, bobMember.Id) {
		if !around(&at, 2*time.Hour) || at.Before(until.Add(chat.AfterQuiet)) {
			t.Errorf("a reminder waits until %v, want the end of the pause, %v, and %s", at, until, chat.AfterQuiet)
		}
	}

	later := into[openapi.SavedMessage](t, a.call(t, bob, http.MethodPut, savedPath(acme, "/", moved.Id.String()),
		object{"remindAt": time.Now().Add(3 * time.Hour)}, ifMatch(entries[moved.Id].Etag)), http.StatusOK)
	if later.Due {
		t.Errorf("with a new time the entry is still due: %+v", later)
	}
	if got := a.call(t, bob, http.MethodDelete, savedPath(acme, "/", done.Id.String()), nil); got.status != http.StatusNoContent {
		t.Fatalf("done: status %d, body %q", got.status, got.body)
	}
	bobTab.hears(t, "saved.changed", "saved.changed")
	silent("after the changes")

	ended := a.settles(t, bob, object{"pausedUntil": nil}).QuietTime.EndedAt
	// At once: the job does not wait for the next look at the queue.
	if n := a.count(t, "select count(*) from river.river_job where kind = 'saved_message_reminder' and state = 'scheduled' and not args ? 'messageId'"); n != 0 {
		t.Error("the job that brings the reminder forward waits to be scheduled")
	}
	heard := bobTab.hears(t, "quiet.changed", "saved.changed", "notification.created")[2]
	if heard.MessageID != kept.Id || ended == nil {
		t.Fatalf("after the pause, ended at %v, bob heard %+v, want the reminder of %s", ended, heard, kept.Id)
	}
	list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, "/api/v1/notifications", nil), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].Kind != openapi.NotificationKindReminder || !list.Items[0].CreatedAt.After(*ended) {
		t.Errorf("notifications after the pause, which ended at %v: %+v", ended, list.Items)
	}
	eventually(t, "the push", func() bool { return a.pushes.Pushed("laptop") == 1 })
	if times := a.digestsDue(t, bobMember.Id); len(times) != 1 || !around(&times[0], chat.DigestDelay) {
		t.Errorf("the e-mail about the reminder is due at %v, want after %s", times, chat.DigestDelay)
	}
	a.age(t, acme, "16 minutes")
	if err := a.digest(t, acme, bobMember.Id); err != nil {
		t.Fatal(err)
	}
	if letter := a.mails(t, bob.email, 1)[0]; !strings.Contains(letter.Body, "– #"+general.Name+": 1 reminder\n") {
		t.Errorf("the e-mail does not name the reminder:\n%s", letter.Body)
	}

	// The job that waited has nothing left to say when its time comes; the entry with the new time keeps its own.
	a.comesNow(t, bobMember.Id, 150*time.Minute)
	a.remindersDone(t, bobMember.Id)
	l.quiet(t, bobTab)
	if times := a.reminderJobs(t, bobMember.Id); len(times) != 1 || !around(&times[0], 3*time.Hour) {
		t.Errorf("reminders still due at %v, want the one with the new time", times)
	}
}

// Whoever shortens a pause gets the reminder at the end of the shorter one, and if it has become longer again by then, at
// the end of that. A pause that ends by itself needs nobody to bring it forward.
func TestAReminderFollowsTheEndOfAPause(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, ada, acme, general.Id, "later")
	a.reads(t, bob, acme, general.Id, said.Seq)
	a.saves(t, bob, acme, said.Id, object{"remindAt": time.Now().Add(time.Hour)})
	// He sits at his desk all along.
	a.presence.Set(bobMember.Id, openapi.Online)
	a.settles(t, bob, object{"pauseFor": "two_hours"})
	a.startWorker(t)
	a.comesDue(t)
	a.remindersWait(t, bobMember.Id, 1)
	due := func(step string, want ...time.Duration) {
		t.Helper()
		times := a.reminderJobs(t, bobMember.Id)
		if !slices.EqualFunc(times, want, func(at time.Time, ahead time.Duration) bool { return around(&at, ahead) }) {
			t.Errorf("%s: reminders are due at %v, want them after %v", step, times, want)
		}
	}
	shorter := *a.settles(t, bob, object{"pauseFor": "thirty_minutes"}).QuietTime.Until
	due("a shorter pause", 30*time.Minute, 2*time.Hour)
	if at := a.reminderJobs(t, bobMember.Id)[0]; at.Before(shorter.Add(chat.AfterQuiet)) {
		t.Errorf("after a shorter pause, which ends at %v, the reminder is due at %v, want it %s later", shorter, at, chat.AfterQuiet)
	}
	a.settles(t, bob, object{"pauseFor": "one_hour"})
	due("a longer one again", 30*time.Minute, 2*time.Hour)
	a.comesNow(t, bobMember.Id, 45*time.Minute)
	a.remindersWait(t, bobMember.Id, 2)
	due("half an hour later", time.Hour, 2*time.Hour)
	if n := a.count(t, "select count(*) from notifications"); n != 0 {
		t.Fatalf("%d reminders stored during the pause", n)
	}

	// The hour passes, and nobody has done anything.
	a.sql(t, `update accounts set quiet = jsonb_set(quiet, '{pausedUntil}', to_jsonb(to_char(now() at time zone 'utc' - interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) where id = $1`, bob.id)
	account, _ := a.account(t, bob)
	if account.QuietTime.EndedAt == nil {
		t.Fatalf("the pause has not ended: %+v", account.QuietTime)
	}
	a.comesNow(t, bobMember.Id, 90*time.Minute)
	eventually(t, "the reminder", func() bool { return len(a.heardOf(t, bob)) == 1 })
	list := into[openapi.NotificationRefList](t, a.call(t, bob, http.MethodGet, "/api/v1/notifications", nil), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].MessageId != said.Id || !list.Items[0].CreatedAt.After(*account.QuietTime.EndedAt) {
		t.Errorf("notifications after the pause, which ended at %v: %+v", account.QuietTime.EndedAt, list.Items)
	}
	a.comesNow(t, bobMember.Id, 3*time.Hour)
	a.remindersDone(t, bobMember.Id)
	if n := a.count(t, "select count(*) from notifications"); n != 1 {
		t.Errorf("%d reminders after the last job, want one", n)
	}
	// It reached him where he sits: no push and no e-mail.
	if n := a.count(t, "select count(*) from notifications where mail_pending"); n != 0 {
		t.Errorf("%d reminders wait for an e-mail although bob is there", n)
	}
}

// What fell due while somebody was deactivated is not signalled, and neither is what the queue gave up on: ending a quiet
// time later brings forward only what waits for that.
func TestResumingBringsNoReminderThatWillNotCome(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	bobMember := a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	missed, failed, waits := a.say(t, ada, acme, general.Id, "missed"), a.say(t, ada, acme, general.Id, "failed"), a.say(t, ada, acme, general.Id, "waits")
	a.reads(t, bob, acme, general.Id, waits.Seq)
	a.startWorker(t)
	soon := object{"remindAt": time.Now().Add(time.Hour)}
	a.saves(t, bob, acme, missed.Id, soon)
	be := func(status string) {
		t.Helper()
		into[openapi.Member](t, a.call(t, ada, http.MethodPatch, spacePath(acme, "/members/"+bobMember.Id.String()), object{"status": status}), http.StatusOK)
	}
	be("deactivated")
	a.comesDue(t)
	a.remindersDone(t, bobMember.Id)
	be("active")

	a.settles(t, bob, object{"pauseFor": "two_hours"})
	a.saves(t, bob, acme, failed.Id, soon)
	a.sql(t, "update saved_messages set remind_at = now() - interval '1 day' where message_id = $1", failed.Id)
	a.sql(t, "update river.river_job set state = 'discarded', finalized_at = now() where args->>'messageId' = $1", failed.Id.String())
	a.saves(t, bob, acme, waits.Id, soon)
	a.comesDue(t)
	a.remindersWait(t, bobMember.Id, 1)
	a.settles(t, bob, object{"pausedUntil": nil})
	eventually(t, "the reminder that waited", func() bool { return len(a.heardOf(t, bob)) > 0 })
	a.remindersDone(t, bobMember.Id)
	a.hears(t, bob, map[uuid.UUID]openapi.NotificationKind{waits.Id: openapi.NotificationKindReminder})
	if got := a.savedOf(t, bob, acme, "?due=true"); len(got.Items) != 3 {
		t.Errorf("due are %+v, want all three", got.Items)
	}
}

// Ending a quiet time brings forward what waits in every Space of the account, and nothing of anybody else.
func TestResumingBringsTheRemindersOfEverySpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme, globex := a.space(t, ada, "acme"), a.space(t, ada, "globex")
	want := map[uuid.UUID]openapi.NotificationKind{}
	var members []uuid.UUID
	for _, space := range []openapi.Space{acme, globex} {
		members = append(members, a.join(t, ada, space, bob, "member").Id)
		said := a.say(t, ada, space, a.mainChannel(t, ada, space).Id, "later")
		a.reads(t, bob, space, said.ConversationId, said.Seq)
		a.saves(t, bob, space, said.Id, object{"remindAt": time.Now().Add(time.Hour)})
		want[said.Id] = openapi.NotificationKindReminder
		if space.Id == acme.Id {
			a.saves(t, ada, space, said.Id, object{"remindAt": time.Now().Add(time.Hour)})
			members = append(members, said.Author.Id)
		}
	}
	for _, who := range []*person{ada, bob} {
		a.settles(t, who, object{"pauseFor": "tomorrow"})
	}
	a.startWorker(t)
	a.comesDue(t)
	for _, member := range members {
		a.remindersWait(t, member, 1)
	}
	a.settles(t, bob, object{"pausedUntil": nil})
	eventually(t, "both reminders", func() bool { return len(a.heardOf(t, bob)) == 2 })
	a.hears(t, bob, want)
	a.hears(t, ada, nil)
}

func TestPauseAndResumeAsCommands(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.settles(t, bob, object{"timeZone": "Europe/Berlin"})

	said := a.ran(t, bob, acme, general.Id, "/pause 2h")
	if account, _ := a.account(t, bob); !around(account.PausedUntil, 2*time.Hour) {
		t.Errorf("after /pause 2h until %v", account.PausedUntil)
	}
	if said.Reply == nil || !strings.HasPrefix(said.Reply.Body, "Notifications are paused until ") || !strings.HasSuffix(said.Reply.Body, "(Europe/Berlin).") {
		t.Errorf("/pause answers %+v", said.Reply)
	}
	if own, _ := a.account(t, ada); own.PausedUntil != nil {
		t.Error("/pause paused somebody else")
	}
	if back := a.ran(t, bob, acme, general.Id, "/resume"); back.Reply == nil || back.Reply.Body != "You are notified again." {
		t.Errorf("/resume answers %+v", back.Reply)
	}
	if account, _ := a.account(t, bob); account.PausedUntil != nil || account.QuietTime.Until != nil {
		t.Errorf("after /resume: %+v", account.QuietTime)
	}
	for text, want := range map[string]string{"/pause": "text: required", "/pause forever": "text: invalid", "/resume now": "text: invalid"} {
		got := a.call(t, bob, http.MethodPost, spacePath(acme, "/conversations/"+general.Id.String()+"/commands"), object{"text": text, "clientId": uuid.New()})
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("%s: status %d, body %q", text, got.status, got.body)
		}
	}
	for _, command := range into[openapi.CommandList](t, a.call(t, bob, http.MethodGet, spacePath(acme, "/commands"), nil), http.StatusOK).Items {
		if (command.Choices != nil) != (command.Name == "pause" || command.Name == "status") {
			t.Errorf("/%s offers %v", command.Name, command.Choices)
		}
	}
}

// The others see that somebody's notifications are paused, also while they are offline, and neither why nor until
// when. Another space sees nothing.
func TestWhoHasPausedIsShownToTheMembersOfTheirSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	globex := a.space(t, eve, "globex")
	adaMember := acme.Membership.MemberId
	l := a.startRealtime(t)
	bobTab, eveTab := l.open(t, bob), l.open(t, eve)
	paused := func(b *tab) *bool {
		t.Helper()
		got := b.hears(t, "presence")[0]
		if len(got.Members) != 1 || got.Members[0].MemberId != adaMember {
			t.Fatalf("%s heard of %+v, want ada", b.who.name, got.Members)
		}
		return got.Members[0].NotificationsPaused
	}
	is := func(got *bool, want bool, when string) {
		t.Helper()
		if got == nil || *got != want {
			t.Errorf("%s: paused %v, want %v", when, got, want)
		}
	}
	watch := object{"type": "presence.watch", "spaceId": acme.Id, "memberIds": []uuid.UUID{adaMember}}

	// Ada has no tab open.
	a.settles(t, ada, object{"pauseFor": "one_hour"})
	bobTab.says(t, watch)
	is(paused(bobTab), true, "while ada is offline")

	adaTab := l.open(t, ada)
	is(paused(bobTab), true, "once ada is connected")
	a.settles(t, ada, object{"pausedUntil": nil})
	adaTab.hears(t, "quiet.changed")
	is(paused(bobTab), false, "once ada has resumed")
	a.settles(t, ada, object{"pauseFor": "two_hours"})
	adaTab.hears(t, "quiet.changed")
	is(paused(bobTab), true, "once ada has paused again")

	// Neither the space of others nor one's own tells anything about ada.
	eveTab.says(t, watch)
	eveTab.says(t, object{"type": "presence.watch", "spaceId": globex.Id, "memberIds": []uuid.UUID{adaMember}})
	is(paused(eveTab), false, "from another space")
	l.quiet(t, adaTab, bobTab, eveTab)
}
