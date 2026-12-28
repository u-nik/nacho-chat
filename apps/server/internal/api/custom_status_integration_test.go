//go:build integration

package api_test

import (
	"context"
	"image/color"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/customstatus"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The status a member gives themselves in a space (docs/specification.md 3.13).

func statusPath(space openapi.Space) string {
	return spacePath(space, "/members/me/status")
}

// setsStatus gives who a status in the space and returns the member as the answer shows them.
func (a *app) setsStatus(t *testing.T, who *person, space openapi.Space, status object) openapi.Member {
	t.Helper()
	return into[openapi.Member](t, a.call(t, who, http.MethodPut, statusPath(space), status), http.StatusOK)
}

func (a *app) clearsStatus(t *testing.T, who *person, space openapi.Space) {
	t.Helper()
	if cleared := into[openapi.Member](t, a.call(t, who, http.MethodDelete, statusPath(space), nil), http.StatusOK); cleared.CustomStatus != nil {
		t.Errorf("%s cleared the status and has %+v", who.name, *cleared.CustomStatus)
	}
}

// shownStatus is a status as a test compares it: the emoji, whether it moves, and the text, empty for none.
func shownStatus(status *openapi.CustomStatus) string {
	if status == nil {
		return ""
	}
	emoji := status.Emoji
	if status.CustomEmoji != nil && status.CustomEmoji.AnimationUrl != nil {
		emoji += " moving"
	}
	return strings.TrimSpace(emoji + " " + status.Text)
}

// statusEnds runs the job that ends the status of a member, the way worker does when its time has come; then nothing
// waits for it any more.
func (a *app) statusEnds(t *testing.T, space openapi.Space, member uuid.UUID, job int64) {
	t.Helper()
	worker := spaces.NewCustomStatusEndWorker(tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry())))
	err := worker.Work(context.Background(), &river.Job[spaces.CustomStatusEndArgs]{
		JobRow: &rivertype.JobRow{ID: job}, Args: spaces.CustomStatusEndArgs{SpaceID: space.Id, MemberID: member},
	})
	if err != nil {
		t.Fatal(err)
	}
	a.sql(t, "delete from river.river_job where id = $1", job)
}

func (a *app) statusJob(t *testing.T, member uuid.UUID) int64 {
	t.Helper()
	return int64(a.count(t, "select coalesce(custom_status_job, 0) from memberships where id = $1", member))
}

// Whoever sees the member sees the status with the member, their messages and in the lists of a conversation, until its
// end has come: from then on nobody does, also before the job has cleared it. Every browser of the space hears of each
// change once.
func TestAStatusIsShownWhereverTheMemberIsUntilItEnds(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob, eve := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "eve")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, bob, "member").Id
	a.space(t, eve, "globex")
	general := a.mainChannel(t, ada, acme)
	said := a.say(t, bob, acme, general.Id, "hello")
	if got := a.reactWith(t, bob, acme, general.Id, said.Id, "👍"); got.status != http.StatusOK && got.status != http.StatusNoContent {
		t.Fatalf("react: status %d, body %q", got.status, got.body)
	}
	direct := a.direct(t, ada, acme, member)
	a.name(t, ada, acme, general.Id, member)
	l := a.startRealtime(t)
	adaTab, bobTab, eveTab := l.open(t, ada), l.open(t, bob), l.open(t, eve)
	heard := func() {
		t.Helper()
		for _, b := range []*tab{adaTab, bobTab} {
			if got := b.hears(t, "member.updated")[0]; got.SpaceID != acme.Id || got.MemberID != member {
				t.Errorf("%s heard of member %s in space %s", b.who.name, got.MemberID, got.SpaceID)
			}
		}
		l.quiet(t, adaTab, bobTab, eveTab)
	}
	// Every place that shows ada the status of bob.
	places := func() map[string]string {
		t.Helper()
		shown := map[string]string{
			"the member":  shownStatus(a.member(t, ada, acme, member).CustomStatus),
			"the list":    shownStatus(memberOf(t, a.members(t, ada, acme), "Bob").CustomStatus),
			"the history": shownStatus(a.history(t, ada, acme, general.Id, "")[0].Author.CustomStatus),
		}
		for _, ref := range a.conversation(t, ada, acme, direct.Id).Participants {
			if ref.Id == member {
				shown["the direct message"] = shownStatus(ref.CustomStatus)
			}
		}
		for place, query := range map[string]string{"the members of the channel": "", "who may post there": "?posters=true"} {
			for _, item := range into[openapi.ConversationMemberList](t, a.call(t, ada, http.MethodGet, conversationPath(acme, general.Id, "/members")+query, nil), http.StatusOK).Items {
				if item.Member.Id == member {
					shown[place] = shownStatus(item.Member.CustomStatus)
				}
			}
		}
		// Named already, so that this changes nothing.
		named := into[openapi.ConversationMember](t, a.call(t, ada, http.MethodPut, posterPath(acme, general.Id, member), nil), http.StatusOK)
		shown["naming who may post"] = shownStatus(named.Member.CustomStatus)
		return shown
	}
	everywhere := func(when, want string) {
		t.Helper()
		shown := places()
		if len(shown) != 7 {
			t.Fatalf("%s: looked at %v", when, shown)
		}
		for place, got := range shown {
			if got != want {
				t.Errorf("%s, %s shows %q, want %q", when, place, got, want)
			}
		}
	}

	until := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Millisecond)
	vacation := object{"emoji": "🌴", "text": "  On vacation ", "expiresAt": until}
	own := a.setsStatus(t, bob, acme, vacation)
	if own.Id != member || shownStatus(own.CustomStatus) != "🌴 On vacation" || own.CustomStatus.ExpiresAt == nil || !own.CustomStatus.ExpiresAt.Equal(until) || own.CustomStatus.CustomEmoji != nil {
		t.Fatalf("the answer shows %+v", own.CustomStatus)
	}
	heard()
	everywhere("with a status", "🌴 On vacation")
	if reacted := into[openapi.ReactionList](t, a.call(t, ada, http.MethodGet, messagePath(acme, general.Id, said.Id)+"/reactions", nil), http.StatusOK); reacted.Items[0].Member.CustomStatus != nil {
		t.Error("a reaction carries the status, which no client shows there")
	}
	first := a.statusJob(t, member)
	if due := a.jobsDue(t, "custom_status_end", member); len(due) != 1 || !due[0].Equal(until) {
		t.Errorf("the status ends at %v, want %v", due, until)
	}
	// The same again is no news.
	a.setsStatus(t, bob, acme, vacation)
	l.quiet(t, adaTab, bobTab, eveTab)
	if again := a.statusJob(t, member); again != first {
		t.Errorf("the same status waits for job %d, before for %d", again, first)
	}

	// Another one takes its place as a whole, and its end with it.
	a.setsStatus(t, bob, acme, object{"text": "In a meeting", "expiresAt": until.Add(time.Hour)})
	heard()
	everywhere("with a text alone", customstatus.DefaultEmoji+" In a meeting")
	if due := a.jobsDue(t, "custom_status_end", member); len(due) != 1 || !due[0].Equal(until.Add(time.Hour)) {
		t.Errorf("after another status, jobs are due at %v", due)
	}
	// The job of the one before does nothing.
	a.statusEnds(t, acme, member, first)
	l.quiet(t, adaTab, bobTab, eveTab)
	everywhere("after the job of the status before", customstatus.DefaultEmoji+" In a meeting")

	// Its end comes, and the job is late.
	a.sql(t, "update memberships set custom_status_until = now() where id = $1", member)
	everywhere("after its end", "")
	if stored := a.count(t, "select count(*) from memberships where id = $1 and custom_status_text <> ''", member); stored != 1 {
		t.Fatal("the job is not late: the status is gone")
	}
	l.quiet(t, adaTab, bobTab, eveTab)
	job := a.statusJob(t, member)
	a.statusEnds(t, acme, member, job)
	heard()
	if stored := a.count(t, "select count(*) from memberships where id = $1 and custom_status_emoji = '' and custom_status_text = '' and custom_status_until is null and custom_status_job is null", member); stored != 1 {
		t.Error("the job left something of the status")
	}
	a.statusEnds(t, acme, member, job)
	l.quiet(t, adaTab, bobTab, eveTab)

	// Without an end, no job waits; clearing it says so once.
	a.setsStatus(t, bob, acme, object{"emoji": "🏠"})
	heard()
	everywhere("with an emoji alone", "🏠")
	if due := a.jobsDue(t, "custom_status_end", member); len(due) != 0 || a.statusJob(t, member) != 0 {
		t.Errorf("a status without an end has jobs at %v", due)
	}
	// An emoji of the space brings the address of its animation along to all of these places.
	party := a.customEmoji(t, ada, acme, "party", moving())
	for _, b := range []*tab{adaTab, bobTab} {
		b.hears(t, "emoji.changed")
	}
	a.setsStatus(t, bob, acme, object{"emoji": emojiToken(party.Id)})
	heard()
	everywhere("with an emoji that moves", emojiToken(party.Id)+" moving")
	a.clearsStatus(t, bob, acme)
	heard()
	everywhere("after clearing", "")
	a.clearsStatus(t, bob, acme)
	l.quiet(t, adaTab, bobTab, eveTab)
}

// What a status holds is shown as it is to everybody who sees the member: it carries nothing a message would read as a
// mention, and nothing nobody sees.
func TestAStatusIsRefusedWithWhatIsWrongWithIt(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, eve := a.person(t, "ada"), a.person(t, "eve")
	acme, globex := a.space(t, ada, "acme"), a.space(t, eve, "globex")
	theirs := a.customEmoji(t, eve, globex, "party", asPNG(t, plain(16, 16, color.NRGBA{G: 200, A: 255})))
	own := acme.Membership.MemberId
	a.setsStatus(t, ada, acme, object{"text": strings.Repeat("ä", customstatus.MaxLength)})

	mentions := func(token string) object { return object{"text": "ask " + token + " instead"} }
	soon := time.Now().Add(time.Hour)
	for name, test := range map[string]struct {
		status object
		want   []string
	}{
		"nothing":                            {object{}, []string{"text: required"}},
		"an end alone":                       {object{"expiresAt": soon}, []string{"text: required"}},
		"spaces":                             {object{"emoji": "", "text": "   "}, []string{"text: required"}},
		"a text that is too long":            {object{"text": strings.Repeat("ä", customstatus.MaxLength+1)}, []string{"text: too_long"}},
		"two lines":                          {object{"text": "on\nvacation"}, []string{"text: invalid"}},
		"a control character":                {object{"text": "on\u0007vacation"}, []string{"text: invalid"}},
		"a mark that turns the direction":    {object{"text": "on\u202evacation"}, []string{"text: invalid"}},
		"a character nobody sees":            {object{"text": "on\u200bvacation"}, []string{"text: invalid"}},
		"a mention":                          {mentions("<@" + own.String() + ">"), []string{"text: invalid"}},
		"a mention of a group":               {mentions("<@&" + uuid.NewString() + ">"), []string{"text: invalid"}},
		"a mention of everybody":             {mentions("<@channel>"), []string{"text: invalid"}},
		"a channel":                          {mentions("<#" + uuid.NewString() + ">"), []string{"text: invalid"}},
		"an emoji of the space in the text":  {mentions("<:" + uuid.NewString() + ">"), []string{"text: invalid"}},
		"an emoji that is a word":            {object{"emoji": "vacation"}, []string{"emoji: invalid"}},
		"two emoji":                          {object{"emoji": "🌴🌴"}, []string{"emoji: invalid"}},
		"an emoji nobody has":                {object{"emoji": "<:" + uuid.NewString() + ">"}, []string{"emoji: invalid"}},
		"an emoji of another space":          {object{"emoji": "<:" + theirs.Id.String() + ">"}, []string{"emoji: invalid"}},
		"an end that has passed":             {object{"text": "back", "expiresAt": time.Now().Add(-time.Minute)}, []string{"expiresAt: invalid"}},
		"an end more than a year ahead":      {object{"text": "back", "expiresAt": time.Now().AddDate(0, 0, customstatus.MaxDays+1)}, []string{"expiresAt: invalid"}},
		"a pause without an end":             {object{"text": "back", "pauseNotifications": true}, []string{"expiresAt: required"}},
		"an emoji and a text that are wrong": {object{"emoji": "x", "text": "a\tb"}, []string{"text: invalid", "emoji: invalid"}},
	} {
		got := a.call(t, ada, http.MethodPut, statusPath(acme), test.status)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), test.want) {
			t.Errorf("%s: status %d, body %q", name, got.status, got.body)
		}
	}
	if kept := a.member(t, ada, acme, own).CustomStatus; kept == nil || kept.Text != strings.Repeat("ä", customstatus.MaxLength) {
		t.Errorf("a refused status changed the one before: %+v", kept)
	}
	// Another space does not exist for whoever is no member there.
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		var body any
		if method == http.MethodPut {
			body = object{"text": "hello"}
		}
		if got := a.call(t, eve, method, statusPath(acme), body); !got.failed(t, http.StatusNotFound, "not_found") {
			t.Errorf("%s from another space: status %d, body %q", method, got.status, got.body)
		}
	}
}

// An emoji of the space is shown with its name and picture while the space has it, and as the usual one afterwards.
func TestAStatusShowsAnEmojiOfTheSpaceWhileItIsThere(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	own := acme.Membership.MemberId
	party := a.customEmoji(t, ada, acme, "party", asPNG(t, plain(16, 16, color.NRGBA{G: 200, A: 255})))
	token := "<:" + party.Id.String() + ">"
	shown := a.setsStatus(t, ada, acme, object{"emoji": token, "text": "Celebrating"}).CustomStatus
	if shown == nil || shown.Emoji != token || shown.CustomEmoji == nil || shown.CustomEmoji.Id != party.Id || shown.CustomEmoji.Name != "party" || shown.CustomEmoji.ImageUrl != party.ImageUrl {
		t.Fatalf("the status shows %+v", shown)
	}
	a.removeEmoji(t, ada, acme, party.Id)
	for _, when := range []string{"after it was removed", "after it was deleted"} {
		if left := a.member(t, ada, acme, own).CustomStatus; left == nil || shownStatus(left) != customstatus.DefaultEmoji+" Celebrating" || left.CustomEmoji != nil {
			t.Errorf("%s, the status shows %+v", when, left)
		}
		a.sql(t, "update custom_emoji set removed_at = now() - interval '30 days' where id = $1", party.Id)
		a.cleanUpEmoji(t)
	}
	if left := a.count(t, "select count(*) from custom_emoji where id = $1", party.Id); left != 0 {
		t.Error("the status keeps the emoji from being deleted")
	}
	if got := a.call(t, ada, http.MethodPut, statusPath(acme), object{"emoji": token}); !got.failed(t, http.StatusBadRequest, "invalid_request") {
		t.Errorf("the removed emoji again: status %d, body %q", got.status, got.body)
	}
}

// A guest sees the status of whom they share a conversation with, hears when it changes, and sets their own. Of
// somebody they only read about, they get the name and nothing else (docs/specification.md 3.3).
func TestAGuestSeesTheStatusOnlyOfWhomTheySee(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, kim, mia, gil := a.person(t, "ada"), a.person(t, "kim"), a.person(t, "mia"), a.person(t, "gil")
	acme := a.space(t, ada, "acme")
	kimMember, miaMember := a.join(t, ada, acme, kim, "member").Id, a.join(t, ada, acme, mia, "member").Id
	shared := a.channel(t, ada, acme, "shared", nil)
	for _, member := range []uuid.UUID{kimMember, miaMember} {
		if got := a.putInto(t, ada, acme, shared.Id, member); got.status != http.StatusCreated {
			t.Fatalf("add a member: status %d, body %q", got.status, got.body)
		}
	}
	gilMember := a.guest(t, ada, acme, gil, shared.Id).Id
	fromKim := a.say(t, kim, acme, shared.Id, "hello")
	fromMia := a.say(t, mia, acme, shared.Id, "bye")
	a.reactWith(t, mia, acme, shared.Id, fromMia.Id, "👍")
	if got := a.call(t, mia, http.MethodDelete, conversationMemberPath(acme, shared.Id, miaMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("mia leaves: status %d, body %q", got.status, got.body)
	}
	l := a.startRealtime(t)
	gilTab, adaTab := l.open(t, gil), l.open(t, ada)

	a.setsStatus(t, kim, acme, object{"emoji": "🌴", "text": "On vacation"})
	if got := gilTab.hears(t, "member.updated")[0]; got.MemberID != kimMember {
		t.Errorf("the guest heard of member %s, want kim", got.MemberID)
	}
	adaTab.hears(t, "member.updated")
	a.setsStatus(t, mia, acme, object{"emoji": "🤒", "text": "Out sick"})
	adaTab.hears(t, "member.updated")
	l.quiet(t, gilTab, adaTab)

	authors := map[string]string{}
	for _, message := range a.history(t, gil, acme, shared.Id, "") {
		authors[message.Author.Name] = shownStatus(message.Author.CustomStatus)
	}
	if authors["Kim"] != "🌴 On vacation" || authors["Mia"] != "" {
		t.Errorf("the guest reads the authors %v", authors)
	}
	for _, message := range a.history(t, ada, acme, shared.Id, "") {
		if message.Author.Name == "Mia" && shownStatus(message.Author.CustomStatus) != "🤒 Out sick" {
			t.Errorf("a member reads mia as %+v", message.Author)
		}
	}
	reactions := into[openapi.ReactionList](t, a.call(t, gil, http.MethodGet, messagePath(acme, shared.Id, fromMia.Id)+"/reactions", nil), http.StatusOK)
	if len(reactions.Items) != 1 || reactions.Items[0].Member.CustomStatus != nil {
		t.Errorf("the guest reads the reactions %+v", reactions.Items)
	}
	if got := a.call(t, gil, http.MethodGet, memberPath(acme, miaMember), nil); got.status != http.StatusNotFound {
		t.Errorf("the guest reads mia: status %d", got.status)
	}
	// The browser of the guest puts an event in place of what it holds, so none carries what the guest does not read.
	for _, test := range []struct {
		message openapi.Message
		want    string
	}{{fromMia, ""}, {fromKim, "🌴 On vacation"}} {
		a.reactWith(t, ada, acme, shared.Id, test.message.Id, "🎉")
		heard := gilTab.hears(t, "message.updated")[0].Message
		if heard == nil || heard.Id != test.message.Id || shownStatus(heard.Author.CustomStatus) != test.want {
			t.Errorf("the guest hears of the message %+v, want the status %q", heard, test.want)
		}
		adaTab.hears(t, "message.updated")
	}

	// Who comes back is seen again, and who leaves with a status no longer: the page of the guest hears both, since the
	// status of somebody they do not see changes without them.
	if got := a.putInto(t, ada, acme, shared.Id, miaMember); got.status != http.StatusCreated {
		t.Fatalf("add mia again: status %d, body %q", got.status, got.body)
	}
	if got := gilTab.hears(t, "conversation.changed", "members.changed", "member.updated")[2]; got.MemberID != miaMember {
		t.Errorf("the guest heard of member %s, want mia", got.MemberID)
	}
	adaTab.hears(t, "conversation.changed")
	if got := shownStatus(a.member(t, gil, acme, miaMember).CustomStatus); got != "🤒 Out sick" {
		t.Errorf("the guest sees mia again with %q", got)
	}
	if got := a.call(t, mia, http.MethodDelete, conversationMemberPath(acme, shared.Id, miaMember), nil); got.status != http.StatusNoContent {
		t.Fatalf("mia leaves again: status %d, body %q", got.status, got.body)
	}
	if got := gilTab.hears(t, "conversation.changed", "members.changed", "member.updated")[2]; got.MemberID != miaMember {
		t.Errorf("the guest heard of member %s, want mia", got.MemberID)
	}
	adaTab.hears(t, "conversation.changed")

	// A status of the guest's own, which they hear of as well.
	l.quiet(t, gilTab, adaTab)
	if own := a.setsStatus(t, gil, acme, object{"text": "Remote"}); own.Id != gilMember || shownStatus(own.CustomStatus) != customstatus.DefaultEmoji+" Remote" {
		t.Errorf("the guest's own status: %+v", own.CustomStatus)
	}
	if got := gilTab.hears(t, "member.updated")[0]; got.MemberID != gilMember {
		t.Errorf("the guest heard of member %s, want themselves", got.MemberID)
	}
}

// A status can pause the notifications until it ends. Clearing or replacing it ends that pause and no other one.
func TestAStatusPausesTheNotificationsUntilItEnds(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, bob, "member").Id
	home := a.space(t, bob, "home")
	atHome := home.Membership.MemberId
	l := a.startRealtime(t)
	adaTab, bobTab := l.open(t, ada), l.open(t, bob)
	in := func(ahead time.Duration) time.Time { return time.Now().Add(ahead).UTC().Truncate(time.Millisecond) }
	meeting := func(until time.Time, pause bool) object {
		return object{"emoji": "📅", "text": "In a meeting", "expiresAt": until, "pauseNotifications": pause}
	}
	pausedUntil := func(when string, want *time.Time, by ...uuid.UUID) {
		t.Helper()
		account, _ := a.account(t, bob)
		if (account.PausedUntil == nil) != (want == nil) || want != nil && !account.PausedUntil.Equal(*want) {
			t.Errorf("%s: paused until %v, want %v", when, account.PausedUntil, want)
		}
		if account.PausedByStatusOf == nil || !sameIDs(*account.PausedByStatusOf, by) {
			t.Errorf("%s: paused by the status of %v, want %v", when, account.PausedByStatusOf, by)
		}
	}

	before, _ := a.account(t, bob)
	hour, day := in(time.Hour), in(24*time.Hour)
	a.setsStatus(t, bob, acme, meeting(hour, true))
	bobTab.hears(t, "member.updated", "quiet.changed")
	adaTab.hears(t, "member.updated")
	pausedUntil("with a status that pauses", &hour, member)
	// Whoever read the account before writes nothing old back.
	if got := a.call(t, bob, http.MethodPatch, "/api/v1/account", object{"name": "Robert"}, ifMatch(before.Etag)); got.status != http.StatusPreconditionFailed {
		t.Errorf("a change based on the account before the pause: status %d", got.status)
	}
	// Another end moves the pause, and without the field the status keeps only itself.
	a.setsStatus(t, bob, acme, meeting(day, true))
	bobTab.hears(t, "member.updated", "quiet.changed")
	pausedUntil("with a later end", &day, member)
	a.setsStatus(t, bob, acme, meeting(day, false))
	// The status is the same, only the pause is gone: nothing the others would see.
	bobTab.hears(t, "quiet.changed")
	pausedUntil("without the pause", nil)
	if account, _ := a.account(t, bob); !around(account.QuietTime.EndedAt, 0) {
		t.Errorf("the pause ended at %v", account.QuietTime.EndedAt)
	}
	adaTab.hears(t, "member.updated")
	l.quiet(t, adaTab, bobTab)

	// A pause by hand outlasts the status that runs beside it.
	two := in(2 * time.Hour)
	a.settles(t, bob, object{"pausedUntil": two})
	a.setsStatus(t, bob, acme, meeting(day, true))
	pausedUntil("beside a pause by hand", &day, member)
	a.clearsStatus(t, bob, acme)
	pausedUntil("after clearing it", &two)
	a.settles(t, bob, object{"pausedUntil": nil})

	// So does that of a status in another space.
	a.setsStatus(t, bob, acme, meeting(day, true))
	a.setsStatus(t, bob, home, meeting(hour, true))
	pausedUntil("with a status in two spaces", &day, member, atHome)
	a.clearsStatus(t, bob, acme)
	pausedUntil("after clearing one", &hour, atHome)
	// What the person says by hand counts: the status keeps nothing paused any more, nor ends it.
	a.settles(t, bob, object{"pausedUntil": two})
	pausedUntil("after a pause by hand", &two)
	a.clearsStatus(t, bob, home)
	pausedUntil("after clearing the other", &two)

	// A status may last longer than a pause.
	a.setsStatus(t, bob, acme, meeting(in(60*24*time.Hour), true))
	if account, _ := a.account(t, bob); !around(account.PausedUntil, 30*24*time.Hour) {
		t.Errorf("a status of two months pauses until %v", account.PausedUntil)
	}
	if account, _ := a.account(t, ada); account.PausedUntil != nil {
		t.Error("the status paused somebody else")
	}
}

// What waited for the end of a pause is due when clearing the status ends it, in every space of the account.
func TestClearingAStatusBringsWhatWaitedForItsPauseForward(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, home := a.space(t, ada, "acme"), a.space(t, ada, "home")
	a.setsStatus(t, ada, acme, object{"text": "In a meeting", "expiresAt": time.Now().Add(time.Hour), "pauseNotifications": true})
	for _, space := range []openapi.Space{acme, home} {
		if due := a.digestsDue(t, space.Membership.MemberId); len(due) != 0 {
			t.Fatalf("beginning a pause queued e-mails at %v", due)
		}
	}
	a.clearsStatus(t, ada, acme)
	for _, space := range []openapi.Space{acme, home} {
		if due := a.digestsDue(t, space.Membership.MemberId); len(due) != 1 {
			t.Errorf("after the pause, e-mails of %s are due at %v", space.Slug, due)
		}
	}
}

// A deactivated member shows no status and has it again once they are back; leaving the space takes it away for good.
func TestAStatusGoesWithTheMembership(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, bob, "member").Id
	shows := func(when, want string) {
		t.Helper()
		if got := shownStatus(a.member(t, ada, acme, member).CustomStatus); got != want {
			t.Errorf("%s, bob shows %q, want %q", when, got, want)
		}
	}
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)
	// A change of the membership itself is told next to it, and what leaving does to the channels.
	heard := func(when string, others ...string) {
		t.Helper()
		types := append(others, "member.updated")
		heard := adaTab.hears(t, types...)
		if got := heard[len(heard)-1]; got.MemberID != member {
			t.Errorf("%s, ada heard of member %s", when, got.MemberID)
		}
		l.quiet(t, adaTab)
	}
	a.setsStatus(t, bob, acme, object{"emoji": "🌴", "expiresAt": time.Now().Add(time.Hour)})
	heard("set")
	job := a.statusJob(t, member)
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member), object{"status": "deactivated"}); got.status != http.StatusOK {
		t.Fatalf("deactivate: status %d", got.status)
	}
	heard("deactivated", "members.changed")
	shows("deactivated", "")
	if got := a.call(t, bob, http.MethodPut, statusPath(acme), object{"text": "hello"}); !got.failed(t, http.StatusNotFound, "not_found") {
		t.Errorf("a deactivated member sets a status: %d, %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodPatch, memberPath(acme, member), object{"status": "active"}); got.status != http.StatusOK {
		t.Fatalf("reactivate: status %d", got.status)
	}
	heard("reactivated", "members.changed")
	shows("reactivated", "🌴")
	if got := a.call(t, bob, http.MethodDelete, memberPath(acme, member), nil); got.status != http.StatusNoContent {
		t.Fatalf("leave: status %d, body %q", got.status, got.body)
	}
	heard("after leaving", "members.changed")
	shows("after leaving", "")
	back := a.join(t, ada, acme, bob, "member")
	if back.Id != member || back.CustomStatus != nil {
		t.Errorf("back again: %+v", back)
	}
	// The job of the status that is gone finds a member who names none.
	a.statusEnds(t, acme, member, job)
}

// Nobody clears the status of a guest whose end date has come, nor of a deleted account: those who see it hear that it
// is gone.
func TestAStatusGoesWithWhoeverIsTakenOut(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, gil, mia := a.person(t, "ada"), a.person(t, "gil"), a.person(t, "mia")
	acme := a.space(t, ada, "acme")
	guest := a.guest(t, ada, acme, gil, a.channel(t, ada, acme, "lobby", nil).Id).Id
	member := a.join(t, ada, acme, mia, "member").Id
	a.setsStatus(t, gil, acme, object{"emoji": "🌴"})
	a.setsStatus(t, mia, acme, object{"emoji": "🤒", "expiresAt": time.Now().Add(time.Hour)})
	l := a.startRealtime(t)
	adaTab := l.open(t, ada)
	gone := func(who uuid.UUID) {
		t.Helper()
		for {
			if got := adaTab.next(t); got.Type == "member.updated" && got.MemberID == who {
				break
			}
		}
		if got := a.member(t, ada, acme, who).CustomStatus; got != nil {
			t.Errorf("%s shows %+v", who, got)
		}
	}
	a.sql(t, "update memberships set guest_until = now() - interval '1 minute' where id = $1", guest)
	a.expireGuests(t)
	gone(guest)

	if deleted := a.deleteAccount(t, mia, mia.email); deleted.status != http.StatusNoContent {
		t.Fatalf("deletion: status %d, body %q", deleted.status, deleted.body)
	}
	if err := a.finishDeletion(t, mia); err != nil {
		t.Fatalf("finish deletion: %v", err)
	}
	gone(member)
	if left := a.count(t, "select count(*) from memberships where id = $1 and custom_status_emoji <> ''", member); left != 0 {
		t.Error("the deleted account left its status")
	}
}

// /status takes an emoji, a text or both and sets a status without an end; clear removes it.
func TestAStatusIsSetByCommand(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	member := a.join(t, ada, acme, bob, "member").Id
	general := a.mainChannel(t, ada, acme)
	party := a.customEmoji(t, ada, acme, "party", asPNG(t, plain(16, 16, color.NRGBA{G: 200, A: 255})))
	a.setsStatus(t, bob, acme, object{"text": "In a meeting", "expiresAt": time.Now().Add(time.Hour), "pauseNotifications": true})
	for _, test := range []struct{ text, want string }{
		{"/status 🌴 On vacation", "🌴 On vacation"},
		{"/status :party: Celebrating", "<:" + party.Id.String() + "> Celebrating"},
		{"/status back at two", customstatus.DefaultEmoji + " back at two"},
		{"/status CLEAR", ""},
		{"/status 🏠", "🏠"},
		{"/status clear", ""},
	} {
		if ran := a.ran(t, bob, acme, general.Id, test.text); ran.Reply != nil || ran.Message != nil || ran.Command != "status" {
			t.Errorf("%s answers %+v", test.text, ran)
		}
		if got := a.member(t, ada, acme, member).CustomStatus; shownStatus(got) != test.want || got != nil && got.ExpiresAt != nil {
			t.Errorf("%s shows %+v, want %q", test.text, got, test.want)
		}
	}
	if account, _ := a.account(t, bob); account.PausedUntil != nil {
		t.Errorf("the pause of the status before runs until %v", account.PausedUntil)
	}
	for text, want := range map[string]string{
		"/status": "text: required", "/status :nobody: here": "text: invalid", "/status two\nlines": "text: invalid", "/status " + strings.Repeat("a", 101): "text: too_long",
	} {
		got := a.run(t, bob, acme, general.Id, text)
		if !got.failed(t, http.StatusBadRequest, "invalid_request") || !slices.Equal(got.fields(t), []string{want}) {
			t.Errorf("%q: status %d, body %q", text, got.status, got.body)
		}
	}
	if own := a.member(t, bob, acme, acme.Membership.MemberId); own.CustomStatus != nil {
		t.Error("/status gave somebody else a status")
	}
}

// The other space of a shared channel sees the member as a stand-in, and no status of theirs (docs/specification.md 3.27).
func TestAStatusStaysInItsSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	s := a.sharing(t)
	a.say(t, s.mia, s.acme, s.launch.Id, "hello over there")
	var copied openapi.Message
	eventually(t, "the message is copied", func() bool {
		for _, message := range a.history(t, s.bob, s.globex, s.copy.Id, "") {
			if message.Body == "hello over there" {
				copied = message
				return true
			}
		}
		return false
	})
	a.setsStatus(t, s.mia, s.acme, object{"emoji": "🌴", "text": "On vacation"})
	if jobs := a.jobs(t, "shared_member_shown"); len(jobs) != 0 {
		t.Errorf("the status queued %v for the other space", jobs)
	}
	if there := a.member(t, s.bob, s.globex, copied.Author.Id); there.CustomStatus != nil {
		t.Errorf("the other space shows %+v", there.CustomStatus)
	}
}

// What the account export says about the membership includes the status; the export of the space does not (3.15).
func TestTheAccountExportNamesTheStatus(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada, bob := a.person(t, "ada"), a.person(t, "bob")
	acme := a.space(t, ada, "acme")
	a.join(t, ada, acme, bob, "member")
	a.setsStatus(t, bob, acme, object{"emoji": "🌴", "text": "On vacation, really"})
	own, raw := exportedWithBody[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if len(own.Spaces) != 1 || shownStatus(own.Spaces[0].Membership.CustomStatus) != "🌴 On vacation, really" {
		t.Errorf("the account export leaves the status out: %s", raw)
	}
	if _, raw := exportedWithBody[openapi.SpaceExport](t, a, ada, spacePath(acme, "/export"), "nacho-acme"); strings.Contains(string(raw), "On vacation, really") {
		t.Error("the export of the space carries the status")
	}
	party := a.customEmoji(t, ada, acme, "party", moving())
	a.setsStatus(t, bob, acme, object{"emoji": emojiToken(party.Id)})
	own = exported[openapi.AccountExport](t, a, bob, "/api/v1/account/export", "nacho-account")
	if shown := shownStatus(own.Spaces[0].Membership.CustomStatus); shown != emojiToken(party.Id)+" moving" {
		t.Errorf("the account export names an emoji that moves as %q", shown)
	}
}
