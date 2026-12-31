//go:build integration

package chat_test

import (
	"context"
	"maps"
	"testing"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/accounts"
	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/apptest"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// What the author of a direct message learns about who has seen it (docs/specification.md 3.13). Who hears of a change,
// what the exports hold and a direct message with another space are tested in internal/api.

// views reports that who has the messages up to seq in front of them.
func views(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, seq int64) {
	t.Helper()
	inView := true
	_, err := d.Chat.SetReadState(t.Context(), who.Principal(), space.Id, conversation, openapi.ReadStateUpdate{LastReadSeq: seq, InView: &inView})
	if err != nil {
		t.Fatalf("%s has seen up to %d: %v", who.Name, seq, err)
	}
}

// expectSeen checks what who learns in a conversation: up to where each of the others has seen their messages.
func expectSeen(t *testing.T, d *apptest.Domain, when string, who *apptest.Person, space openapi.Space, conversation uuid.UUID, want map[uuid.UUID]int64) openapi.ConversationSeen {
	t.Helper()
	seen := membership(t, d, who, space, conversation).Seen
	if seen == nil {
		t.Fatalf("%s: %s learns nothing of what was seen", when, who.Name)
	}
	got := map[uuid.UUID]int64{}
	for _, other := range seen.Others {
		got[other.MemberId] = other.LastSeenSeq
	}
	if !maps.Equal(got, want) {
		t.Errorf("%s: %s learns that was seen %v, want %v", when, who.Name, got, want)
	}
	return *seen
}

// expectNoSeen checks that who learns nothing at all in a conversation, neither one by one nor in the list.
func expectNoSeen(t *testing.T, d *apptest.Domain, when string, who tenant.Principal, space openapi.Space, conversation uuid.UUID) {
	t.Helper()
	got, err := d.Chat.GetConversation(t.Context(), who, space.Id, conversation)
	if err != nil {
		t.Fatalf("%s: %v", when, err)
	}
	if got.Membership == nil || got.Membership.Seen != nil {
		t.Errorf("%s: the conversation says %+v, want a membership without what was seen", when, got.Membership)
	}
	list, err := d.Chat.ListConversations(t.Context(), who, space.Id, nil, nil)
	if err != nil {
		t.Fatalf("%s: %v", when, err)
	}
	for _, listed := range list.Items {
		if listed.Id == conversation && listed.Membership.Seen != nil {
			t.Errorf("%s: the list says %+v", when, listed.Membership.Seen)
		}
	}
}

// showsSeen switches for the account of who whether direct messages show what was seen.
func showsSeen(t *testing.T, d *apptest.Domain, who *apptest.Person, shown bool) {
	t.Helper()
	caller := accounts.Caller{AccountID: who.AccountID}
	now, err := d.Accounts.Get(t.Context(), caller)
	if err != nil {
		t.Fatal(err)
	}
	after, err := d.Accounts.Update(t.Context(), caller, &now.Etag, openapi.AccountUpdate{ShowSeen: &shown})
	if err != nil || after.ShowSeen == nil || *after.ShowSeen != shown {
		t.Fatalf("%s switches it to %v: %v, %v", who.Name, shown, after.ShowSeen, err)
	}
}

// spaceShowsSeen switches it for a whole space.
func spaceShowsSeen(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, shown bool) {
	t.Helper()
	now, err := d.Spaces.Get(t.Context(), who.Actor, space.Id)
	if err != nil {
		t.Fatal(err)
	}
	after, err := d.Spaces.Update(t.Context(), who.Actor, space.Id, &now.Etag, openapi.SpaceUpdate{Settings: &openapi.SpaceSettingsUpdate{ShowSeen: &shown}})
	if err != nil || after.Settings.ShowSeen != shown {
		t.Fatalf("the space switches it to %v: %+v, %v", shown, after.Settings, err)
	}
}

// forget works the job that deletes what no longer counts, of one member or of the whole space.
func forget(t *testing.T, d *apptest.Domain, space openapi.Space, member *uuid.UUID) {
	t.Helper()
	// A batch of two rows: what lies behind the first batch counts as well.
	worker := chat.NewSeenForgetWorker(d.Chat).WithBatchSize(2)
	if err := worker.Work(t.Context(), &river.Job[chat.SeenForgetArgs]{Args: chat.SeenForgetArgs{SpaceID: space.Id, MemberID: member}}); err != nil {
		t.Fatal(err)
	}
}

// storedSeen counts in how many conversations of the space it is stored what somebody has seen.
func storedSeen(t *testing.T, d *apptest.Domain, space openapi.Space) int {
	t.Helper()
	return d.Count(t, "select count(*) from conversation_members where space_id = $1 and (seen_seq > 0 or seen_of <> '{}')", space.Id)
}

func directWith(t *testing.T, d *apptest.Domain, who *apptest.Person, space openapi.Space, members ...uuid.UUID) openapi.Conversation {
	t.Helper()
	conversation, _, err := open(t, d, who.Principal(), space, members...)
	if err != nil {
		t.Fatal(err)
	}
	return conversation
}

func TestTheAuthorLearnsThatADirectMessageWasSeen(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	inAcme := d.Join(t, ada, acme, bob).Id
	direct := directWith(t, d, ada, acme, inAcme)
	first := d.Say(t, ada, acme, direct.Id, "one")
	second := d.Say(t, ada, acme, direct.Id, "two")
	none := map[uuid.UUID]int64{}

	// Marking as read says nothing about it, whichever way it comes about.
	expectSeen(t, d, "before anything", ada, acme, direct.Id, none)
	read(t, d, bob, acme, direct.Id, 1)
	expectSeen(t, d, "marked as read by hand", ada, acme, direct.Id, none)
	readAll(t, d, bob, acme, direct.Id)
	readAll(t, d, bob, acme)
	expectSeen(t, d, "marked everything as read", ada, acme, direct.Id, none)

	// Also where the read state had gone ahead of it.
	views(t, d, bob, acme, direct.Id, 1)
	seen := expectSeen(t, d, "one seen", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 1})
	if seen.LastSeenSeq != 0 || seen.EverybodyShares != nil {
		t.Errorf("ada learns %+v, want that she has seen nothing herself, and nothing about who shares it between two", seen)
	}
	if own := expectSeen(t, d, "bob wrote nothing", bob, acme, direct.Id, none); own.LastSeenSeq != 1 {
		t.Errorf("bob has seen up to %d, want 1", own.LastSeenSeq)
	}

	// Seen stays seen.
	read(t, d, bob, acme, direct.Id, 0)
	views(t, d, bob, acme, direct.Id, 0)
	if _, err := d.Chat.UpdateMessage(t.Context(), ada.Principal(), acme.Id, direct.Id, first.Id, openapi.MessageUpdate{Body: "one, edited"}); err != nil {
		t.Fatal(err)
	}
	expectSeen(t, d, "marked as unread, and edited", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 1})
	if err := d.Chat.DeleteMessage(t.Context(), ada.Principal(), acme.Id, direct.Id, first.Id); err != nil {
		t.Fatal(err)
	}
	expectSeen(t, d, "the one seen deleted", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 1})

	// The number names a message of the author, not what else was seen after it.
	d.Say(t, bob, acme, direct.Id, "three")
	views(t, d, bob, acme, direct.Id, 3)
	expectSeen(t, d, "up to bob's own", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 2})

	// A reply counts where it was also sent to the conversation, at its place there, and nowhere else.
	answer(t, d, ada, acme, direct.Id, second.Id, "only in the thread")
	also := true
	shown, _, err := d.Chat.CreateReply(t.Context(), ada.Principal(), acme.Id, direct.Id, second.Id, openapi.ReplyCreate{ClientId: uuid.New(), Body: "four", AlsoInConversation: &also})
	if err != nil || shown.ConversationPlace == nil || shown.ConversationPlace.Seq != 4 {
		t.Fatalf("the reply stands at %+v: %v", shown.ConversationPlace, err)
	}
	expectSeen(t, d, "the reply not seen yet", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 2})
	views(t, d, bob, acme, direct.Id, 4)
	expectSeen(t, d, "the reply seen", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 4})

	// Whoever is gone has seen what they have seen.
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, inAcme, false); err != nil {
		t.Fatal(err)
	}
	expectSeen(t, d, "bob removed from the space", ada, acme, direct.Id, map[uuid.UUID]int64{inAcme: 4})
}

func TestWhatWasInViewSetsNoReadStateBack(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	direct := directWith(t, d, ada, acme, bobID)
	for _, text := range []string{"one", "two", "three"} {
		d.Say(t, ada, acme, direct.Id, text)
	}
	readUpTo := func(when string, want int64) {
		t.Helper()
		if got := membership(t, d, bob, acme, direct.Id); got.LastReadSeq != want || got.UnreadCount != 3-want {
			t.Errorf("%s: bob has read up to %d with %d unread, want up to %d", when, got.LastReadSeq, got.UnreadCount, want)
		}
	}

	// The phone has read everything; the laptop wakes up, shows the first message and does not know that yet.
	read(t, d, bob, acme, direct.Id, 3)
	inView := true
	state, err := d.Chat.SetReadState(t.Context(), bob.Principal(), acme.Id, direct.Id, openapi.ReadStateUpdate{LastReadSeq: 1, InView: &inView})
	if err != nil || state.LastReadSeq != 3 || state.UnreadCount != 0 {
		t.Errorf("the laptop hears %+v, %v, want that everything up to 3 is read", state, err)
	}
	readUpTo("after the report of the laptop", 3)
	expectSeen(t, d, "after the report of the laptop", ada, acme, direct.Id, map[uuid.UUID]int64{bobID: 1})

	// By hand it goes back, and what is in view then takes it forward again.
	read(t, d, bob, acme, direct.Id, 0)
	readUpTo("marked as unread", 0)
	views(t, d, bob, acme, direct.Id, 2)
	readUpTo("seen up to the second", 2)
}

// reportInView is views for a goroutine of its own, without the test in its hands.
func reportInView(d *apptest.Domain, who *apptest.Person, space openapi.Space, conversation uuid.UUID, seq int64) error {
	inView := true
	_, err := d.Chat.SetReadState(context.Background(), who.Principal(), space.Id, conversation, openapi.ReadStateUpdate{LastReadSeq: seq, InView: &inView})
	return err
}

// overlaps runs the statement on the row of a member in a conversation, which holds it, starts work, and once that waits
// for the row, runs meanwhile and lets go. It returns what became of work.
func overlaps(t *testing.T, d *apptest.Domain, conversation, member uuid.UUID, statement string, work func() error, meanwhile func()) error {
	t.Helper()
	tx, err := d.Owner(t).Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), statement, conversation, member); err != nil {
		t.Fatal(err)
	}
	var pid int32
	if err := tx.QueryRow(t.Context(), "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- work() }()
	apptest.Eventually(t, "waiting for the row or being done", func() bool {
		return len(done) > 0 || d.Count(t, "select count(*) from pg_locks where not granted and $1 = any (pg_blocking_pids(pid))", pid) > 0
	})
	if len(done) > 0 {
		t.Fatalf("it did not wait: %v", <-done)
	}
	meanwhile()
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	return <-done
}

// What changes the row of the member while a report waits for it counts.
func TestWhatWasInViewMeetsAnotherChangeOfTheReadState(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	town := d.MainChannel(t, bob, acme)
	for _, text := range []string{"one", "two", "three"} {
		d.Say(t, ada, acme, town.Id, text)
	}

	report := func() error { return reportInView(d, bob, acme, town.Id, 2) }
	err := overlaps(t, d, town.Id, bobID, "update conversation_members set last_read_seq = 3 where conversation_id = $1 and member_id = $2", report, func() {})
	if err != nil {
		t.Fatal(err)
	}
	if got := membership(t, d, bob, acme, town.Id); got.LastReadSeq != 3 {
		t.Errorf("read up to %d, want 3 as the other device said meanwhile", got.LastReadSeq)
	}

	read(t, d, bob, acme, town.Id, 0)
	err = overlaps(t, d, town.Id, bobID, "delete from conversation_members where conversation_id = $1 and member_id = $2", report, func() {})
	if !apptest.Refused(err, apierror.CodeNotFound) {
		t.Errorf("a report from somebody who left meanwhile = %v, want not_found", err)
	}
}

// A report under way and the switch do not miss each other, whichever of them comes first.
func TestAReportUnderWayLeavesNothingBehindTheSwitch(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	direct := directWith(t, d, ada, acme, bobID)
	d.Say(t, ada, acme, direct.Id, "one")
	// Read already: the report has nothing to change but what was seen.
	read(t, d, bob, acme, direct.Id, 1)

	// The report waits, and bob switches it off meanwhile: it notes nothing any more.
	report := func() error { return reportInView(d, bob, acme, direct.Id, 1) }
	err := overlaps(t, d, direct.Id, bobID, "select from conversation_members where conversation_id = $1 and member_id = $2 for update",
		report, func() { showsSeen(t, d, bob, false) })
	if err != nil {
		t.Fatal(err)
	}
	if n := storedSeen(t, d, acme); n != 0 {
		t.Error("a report that waited while bob switched it off is stored")
	}

	// The other way round: a report has asked before bob switched it off and has yet to commit. The job waits for it.
	err = overlaps(t, d, direct.Id, bobID, "update conversation_members set seen_seq = 1 where conversation_id = $1 and member_id = $2", func() error {
		job := &river.Job[chat.SeenForgetArgs]{Args: chat.SeenForgetArgs{SpaceID: acme.Id, MemberID: &bobID}}
		return chat.NewSeenForgetWorker(d.Chat).Work(context.Background(), job)
	}, func() {})
	if err != nil {
		t.Fatal(err)
	}
	if n := storedSeen(t, d, acme); n != 0 {
		t.Error("what a report under way stored outlives the job")
	}
}

func TestInAGroupOnlyTheAuthorLearnsWhoHasSeenAMessage(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme := d.Space(t, ada, "acme")
	bobID, cyID := d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, cy).Id
	group := directWith(t, d, ada, acme, bobID, cyID)
	d.Say(t, ada, acme, group.Id, "from ada")
	d.Say(t, bob, acme, group.Id, "from bob")
	d.Say(t, bob, acme, group.Id, "from bob again")

	views(t, d, cy, acme, group.Id, 2)
	seen := expectSeen(t, d, "cy has seen two", ada, acme, group.Id, map[uuid.UUID]int64{cyID: 1})
	if seen.EverybodyShares == nil || !*seen.EverybodyShares {
		t.Errorf("ada learns %+v, want that everybody shares it", seen)
	}
	expectSeen(t, d, "cy has seen two", bob, acme, group.Id, map[uuid.UUID]int64{cyID: 2})
	expectSeen(t, d, "cy has seen two and written none", cy, acme, group.Id, map[uuid.UUID]int64{})
	views(t, d, bob, acme, group.Id, 3)
	expectSeen(t, d, "both have seen it", ada, acme, group.Id, map[uuid.UUID]int64{bobID: 1, cyID: 1})
	expectSeen(t, d, "bob has seen ada's, which is none of cy's business", cy, acme, group.Id, map[uuid.UUID]int64{})

	// Somebody who does not share it: the others learn that somebody does not, never who.
	showsSeen(t, d, cy, false)
	seen = expectSeen(t, d, "cy shares nothing", ada, acme, group.Id, map[uuid.UUID]int64{bobID: 1})
	if seen.EverybodyShares == nil || *seen.EverybodyShares {
		t.Errorf("ada learns %+v, want that not everybody shares it", seen)
	}
	expectNoSeen(t, d, "cy shares nothing", cy.Principal(), acme, group.Id)
	// With only one other left, it would name them.
	if err := d.Spaces.RemoveMember(t.Context(), ada.Actor, acme.Id, bobID, false); err != nil {
		t.Fatal(err)
	}
	if seen = expectSeen(t, d, "bob gone", ada, acme, group.Id, map[uuid.UUID]int64{bobID: 1}); seen.EverybodyShares != nil {
		t.Errorf("ada learns %+v, want nothing about who shares it", seen)
	}
}

// Seeing a message that asks for acknowledgement does not acknowledge it, and seeing a covered one does not open it.
func TestSeeingAMessageNeitherAcknowledgesNorOpensIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	direct := directWith(t, d, ada, acme, bobID)
	allowsSelfDeleting(t, d, acme, true)
	asked := marks(t, d, ada, acme, direct.Id, "maintenance tonight", openapi.Urgent, true)
	covered := covers(t, d, ada, acme, direct.Id, "the door code")

	views(t, d, bob, acme, direct.Id, covered.Seq)
	expectSeen(t, d, "bob has seen both", ada, acme, direct.Id, map[uuid.UUID]int64{bobID: covered.Seq})
	if got := acknowledgements(t, d, ada, acme, asked, openapi.Missing, 50); acknowledgedBy(got) != bob.Name {
		t.Errorf("still to acknowledge it: %s, want %s", acknowledgedBy(got), bob.Name)
	}
	if got := openedOf(t, d, ada, covered, acme); got != [2]int{0, 1} {
		t.Errorf("opened by %d of %d, want 0 of 1", got[0], got[1])
	}

	// The other way round, either of them says nothing about what was seen.
	asked = marks(t, d, ada, acme, direct.Id, "maintenance tomorrow", openapi.Urgent, true)
	acknowledges(t, d, bob, acme, asked)
	opens(t, d, bob, covers(t, d, ada, acme, direct.Id, "the other code"), acme)
	expectSeen(t, d, "bob has acknowledged one and opened one", ada, acme, direct.Id, map[uuid.UUID]int64{bobID: covered.Seq})
}

func TestSwitchingOffWhatWasSeenTakesItBack(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob, cy := d.Person(t, "ada"), d.Person(t, "bob"), d.Person(t, "cy")
	acme, globex := d.Space(t, ada, "acme"), d.Space(t, ada, "globex")
	bobID, cyID := d.Join(t, ada, acme, bob).Id, d.Join(t, ada, acme, cy).Id
	bobThere := d.Join(t, ada, globex, bob).Id
	direct, group := directWith(t, d, ada, acme, bobID), directWith(t, d, ada, acme, bobID, cyID)
	elsewhere := directWith(t, d, ada, globex, bobThere)
	for _, conversation := range []uuid.UUID{direct.Id, group.Id} {
		d.Say(t, ada, acme, conversation, "one")
		d.Say(t, bob, acme, conversation, "two")
		views(t, d, bob, acme, conversation, 2)
		views(t, d, ada, acme, conversation, 2)
	}
	d.Say(t, ada, globex, elsewhere.Id, "one")
	views(t, d, bob, globex, elsewhere.Id, 1)
	views(t, d, cy, acme, group.Id, 2)
	if n := storedSeen(t, d, acme); n != 5 {
		t.Fatalf("stored in %d places, want 5", n)
	}

	// By the reader: at once, in every space, also for what was seen before, and without the job having run.
	showsSeen(t, d, bob, false)
	expectSeen(t, d, "bob switched it off", ada, acme, direct.Id, map[uuid.UUID]int64{})
	expectSeen(t, d, "bob switched it off", ada, acme, group.Id, map[uuid.UUID]int64{cyID: 1})
	expectSeen(t, d, "bob switched it off", ada, globex, elsewhere.Id, map[uuid.UUID]int64{})
	// It works both ways: he sees nothing of what the others have seen of his.
	expectNoSeen(t, d, "bob switched it off", bob.Principal(), acme, direct.Id)
	// Nothing new is noted.
	d.Say(t, ada, acme, direct.Id, "three")
	views(t, d, bob, acme, direct.Id, 3)
	const jobs = "select count(*) from river.river_job where kind = 'seen_forget' and args ->> 'memberId' = $1"
	if n := d.Count(t, jobs, bobID) + d.Count(t, jobs, bobThere); n != 2 {
		t.Errorf("%d jobs delete what was stored, want one per space", n)
	}

	// Switched on again before the job ran: what was stored is gone all the same, and what comes from now on counts and
	// survives the job.
	showsSeen(t, d, bob, true)
	expectSeen(t, d, "bob switched it on again", ada, acme, direct.Id, map[uuid.UUID]int64{})
	if own := expectSeen(t, d, "bob switched it on again", bob, acme, direct.Id, map[uuid.UUID]int64{acme.Membership.MemberId: 2}); own.LastSeenSeq != 0 {
		t.Errorf("bob has seen up to %d, want his browser to report anew", own.LastSeenSeq)
	}
	views(t, d, bob, acme, direct.Id, 3)
	forget(t, d, acme, &bobID)
	forget(t, d, globex, &bobThere)
	expectSeen(t, d, "after the job", ada, acme, direct.Id, map[uuid.UUID]int64{bobID: 3})
	expectSeen(t, d, "after the job", ada, acme, group.Id, map[uuid.UUID]int64{cyID: 1})
	if n := storedSeen(t, d, acme); n != 4 {
		t.Errorf("stored in %d places, want 4: what ada, cy and bob again have seen", n)
	}
	if n := storedSeen(t, d, globex); n != 0 {
		t.Errorf("stored in %d places of the other space, want none", n)
	}

	// By the author: she neither shows nor learns it, and the others keep what they know of each other.
	showsSeen(t, d, ada, false)
	expectNoSeen(t, d, "ada switched it off", ada.Principal(), acme, direct.Id)
	expectSeen(t, d, "ada switched it off", bob, acme, direct.Id, map[uuid.UUID]int64{})
	expectSeen(t, d, "ada switched it off", bob, acme, group.Id, map[uuid.UUID]int64{cyID: 2})
	showsSeen(t, d, ada, true)

	// By the space: for everybody, and only there.
	spaceShowsSeen(t, d, ada, acme, false)
	for _, who := range []*apptest.Person{ada, bob, cy} {
		expectNoSeen(t, d, "the space switched it off", who.Principal(), acme, group.Id)
	}
	views(t, d, ada, acme, direct.Id, 3)
	expectSeen(t, d, "the space switched it off", ada, globex, elsewhere.Id, map[uuid.UUID]int64{})
	spaceShowsSeen(t, d, ada, acme, true)
	expectSeen(t, d, "the space switched it on again", ada, acme, direct.Id, map[uuid.UUID]int64{})
	expectSeen(t, d, "the space switched it on again", bob, acme, group.Id, map[uuid.UUID]int64{})
	views(t, d, bob, acme, group.Id, 2)
	forget(t, d, acme, nil)
	expectSeen(t, d, "after the job of the space", ada, acme, group.Id, map[uuid.UUID]int64{bobID: 1})
	if n := storedSeen(t, d, acme); n != 1 {
		t.Errorf("stored in %d places, want only what bob has seen since", n)
	}
}

func TestWhereNobodyLearnsWhatWasSeen(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	created, err := d.Spaces.CreateBot(t.Context(), ada.Actor, acme.Id, openapi.BotCreate{Name: "Deploy"})
	if err != nil {
		t.Fatal(err)
	}
	notes := directWith(t, d, ada, acme, acme.Membership.MemberId)
	withBot := directWith(t, d, ada, acme, created.Id)
	for name, conversation := range map[string]uuid.UUID{
		"a channel": d.MainChannel(t, ada, acme).Id, "the chat with oneself": notes.Id, "a direct message with a bot": withBot.Id,
	} {
		d.Say(t, ada, acme, conversation, "one")
		views(t, d, ada, acme, conversation, 1)
		expectNoSeen(t, d, name, ada.Principal(), acme, conversation)
	}
	views(t, d, bob, acme, d.MainChannel(t, bob, acme).Id, 1)
	if n := storedSeen(t, d, acme); n != 0 {
		t.Errorf("stored in %d places, want nowhere", n)
	}

	// The answer of a custom command is by its bot, which takes no part in the direct message: nothing is kept about it.
	direct := directWith(t, d, ada, acme, bobID)
	d.Say(t, ada, acme, direct.Id, "one")
	answer := d.Say(t, ada, acme, direct.Id, "what the command says")
	d.SQL(t, "update messages set author_id = $1 where id = $2", created.Id, answer.Id)
	views(t, d, bob, acme, direct.Id, 2)
	expectSeen(t, d, "an answer of a command below it", ada, acme, direct.Id, map[uuid.UUID]int64{bobID: 1})
	if n := d.Count(t, "select count(*) from conversation_members where conversation_id = $1 and seen_of ? $2", direct.Id, created.Id.String()); n != 0 {
		t.Error("what was seen of the bot is stored, although it takes no part")
	}

	// A bot in a group counts for nothing: it has nothing in view. It learns nothing either, and neither does an
	// application a person connected.
	group := directWith(t, d, ada, acme, bobID, created.Id)
	d.Say(t, ada, acme, group.Id, "one")
	views(t, d, bob, acme, group.Id, 1)
	if seen := expectSeen(t, d, "a group with a bot", ada, acme, group.Id, map[uuid.UUID]int64{bobID: 1}); seen.EverybodyShares != nil {
		t.Errorf("ada learns %+v, want nothing about who shares it: bob is the only other person", seen)
	}
	expectNoSeen(t, d, "the bot itself", tenant.Bot(created.Id), acme, group.Id)
	connection := uuid.New()
	d.SQL(t, "update spaces set members_may_connect_apps = true where id = $1", acme.Id)
	d.SQL(t, `insert into app_connections (id, account_id, client_id, application, scopes, code_hash, expires_at)
	          values ($1, $2, 'assistant', 'Assistant', '{messages:read}', $3, now() + interval '1 day')`, connection, ada.AccountID, connection[:])
	d.SQL(t, "insert into app_connection_spaces (space_id, connection_id, account_id) values ($1, $2, $3)", acme.Id, connection, ada.AccountID)
	expectNoSeen(t, d, "a connected application", tenant.Application(ada.AccountID, connection), acme, group.Id)
}

func TestWhatADeletedAccountHadSeenGoesWithIt(t *testing.T) {
	t.Parallel()
	d := apptest.NewDomain(t)
	ada, bob := d.Person(t, "ada"), d.Person(t, "bob")
	acme := d.Space(t, ada, "acme")
	bobID := d.Join(t, ada, acme, bob).Id
	direct := directWith(t, d, ada, acme, bobID)
	d.Say(t, ada, acme, direct.Id, "one")
	views(t, d, bob, acme, direct.Id, 1)

	if err := d.Spaces.DeleteAccount(t.Context(), bob.AccountID, "bob@example.com"); err != nil {
		t.Fatal(err)
	}
	expectSeen(t, d, "bob is being deleted", ada, acme, direct.Id, map[uuid.UUID]int64{})
	deletion := spaces.NewAccountDeleteWorker(d.Tenants, d.Spaces, d.Deps.Store)
	if err := deletion.Work(t.Context(), &river.Job[spaces.AccountDeleteArgs]{Args: spaces.AccountDeleteArgs{AccountID: bob.AccountID}}); err != nil {
		t.Fatalf("delete the account: %v", err)
	}
	if n := d.Count(t, "select count(*) from river.river_job where kind = 'seen_forget' and args ->> 'memberId' = $1", bobID); n != 1 {
		t.Fatalf("%d jobs delete what bob had seen, want 1", n)
	}
	forget(t, d, acme, &bobID)
	if n := storedSeen(t, d, acme); n != 0 {
		t.Errorf("stored in %d places, want nowhere", n)
	}
	expectSeen(t, d, "bob is gone", ada, acme, direct.Id, map[uuid.UUID]int64{})
}
