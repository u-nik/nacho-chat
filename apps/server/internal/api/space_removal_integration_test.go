//go:build integration

package api_test

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// pastRestoring puts a space where the owners' time to restore it has run out.
func (a *app) pastRestoring(t *testing.T, space openapi.Space) {
	t.Helper()
	a.sql(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", space.Id)
}

// bulkReplies writes n replies of author to a message directly, numbered after what is there.
func (a *app) bulkReplies(t *testing.T, space openapi.Space, conversation, root, author uuid.UUID, n int) {
	t.Helper()
	a.sql(t, `insert into messages (space_id, id, conversation_id, seq, author_id, client_id, body, thread_root_id)
		select $1, uuidv7(), $2, 200000 + g, $3, gen_random_uuid(), 'reply ' || g, $5
		from generate_series(1, $4::int) g`, space.Id, conversation, author, n, root)
}

func (a *app) messagesIn(t *testing.T, space openapi.Space) int {
	t.Helper()
	return a.count(t, "select count(*) from messages where space_id = $1", space.Id)
}

func (a *app) tenants() *tenant.Tenants {
	return tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
}

// inserter queues what the jobs of a test queue in turn.
func (a *app) inserter(t *testing.T) *river.Client[pgx.Tx] {
	t.Helper()
	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	return jobs
}

// removal works the removal of a space once, in batches of that many messages; with a turn of 0 a run ends after one.
func (a *app) removal(t *testing.T, space openapi.Space, batch int32, turn time.Duration) func(ctx context.Context) error {
	t.Helper()
	removal := spaces.NewRemovalWorker(a.tenants(), a.inserter(t)).WithBatches(batch, turn)
	return func(ctx context.Context) error {
		return removal.Work(ctx, &river.Job[spaces.RemovalArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}, Args: spaces.RemovalArgs{SpaceID: space.Id}})
	}
}

// lineUp reports whether a run ended to line up again behind the other jobs of its queue at once.
func lineUp(err error) bool {
	var again *river.JobSnoozeError
	return errors.As(err, &again) && again.Duration == 0
}

// Every space that is due gets a removal of its own, however many there are, and never a second one.
func TestEverySpaceThatIsDueGetsOneRemovalOfItsOwn(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	due := []openapi.Space{a.space(t, ada, "one"), a.space(t, ada, "two"), a.space(t, ada, "three")}
	recent := a.space(t, ada, "recent")
	a.space(t, ada, "kept")
	for _, space := range due {
		a.pastRestoring(t, space)
	}
	a.sql(t, "update spaces set deleted_at = now(), purge_at = now() + interval '30 days' where id = $1", recent.Id)
	purge := spaces.NewPurgeWorker(a.tenants(), a.inserter(t)).WithPageSize(1)
	for range 2 {
		if err := purge.Work(t.Context(), &river.Job[spaces.PurgeArgs]{JobRow: &rivertype.JobRow{ID: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	for _, space := range due {
		if n := a.count(t, "select count(*) from river.river_job where kind = 'space_removal' and queue = 'maintenance' and args->>'spaceId' = $1", space.Id.String()); n != 1 {
			t.Errorf("%s has %d removals, want 1", space.Slug, n)
		}
	}
	if got := a.jobs(t, "space_removal"); len(got) != len(due) {
		t.Errorf("%d removals for %d spaces that are due", len(got), len(due))
	}
	// One the queue has given up does not keep the space for good.
	a.sql(t, "update river.river_job set state = 'discarded', finalized_at = now() where kind = 'space_removal' and args->>'spaceId' = $1", due[0].Id.String())
	if err := purge.Work(t.Context(), &river.Job[spaces.PurgeArgs]{JobRow: &rivertype.JobRow{ID: 1}}); err != nil {
		t.Fatal(err)
	}
	if got := a.jobs(t, "space_removal"); len(got) != len(due)+1 {
		t.Errorf("%d removals after one was given up, want %d", len(got), len(due)+1)
	}
}

// A removal goes in batches, each for itself: a run that breaks off takes back its batch alone, and the next one goes on
// with what is left (docs/specification.md 5.9). A thread is no exception, however long it is.
func TestAnInterruptedRemovalOfASpaceGoesOnWhereItStopped(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme, kept := a.space(t, ada, "acme"), a.space(t, ada, "kept")
	main, side := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "side", nil)
	author := acme.Membership.MemberId
	root := a.say(t, ada, acme, main.Id, "root")
	a.bulkReplies(t, acme, main.Id, root.Id, author, 17)
	a.bulk(t, acme, main.Id, author, 12)
	a.bulk(t, acme, side.Id, author, 9)
	a.sql(t, "insert into reactions (space_id, message_id, emoji, member_id, emoji_key) select space_id, id, '👍', author_id, '👍' from messages where space_id = $1", acme.Id)
	a.say(t, ada, kept, a.mainChannel(t, ada, kept).Id, "stays")
	a.pastRestoring(t, acme)

	const batch = 5
	one := a.removal(t, acme, batch, 0)
	before := a.messagesIn(t, acme)
	if err := one(t.Context()); !lineUp(err) {
		t.Fatalf("a run whose turn is over: %v, want it to line up again", err)
	}
	left := a.messagesIn(t, acme)
	if left == 0 || left >= before || before-left > 2*batch {
		t.Fatalf("the first batch left %d of %d messages", left, before)
	}
	if n := a.count(t, "select count(*) from spaces where id = $1 and purge_started_at is not null", acme.Id); n != 1 {
		t.Error("the space does not say that its removal has begun")
	}

	// A worker that dies in the middle of a batch: what the batch had removed is there again, the rest stays removed.
	release := a.hold(t, "reactions in access exclusive mode")
	ctx, cancel := context.WithCancel(t.Context())
	broken := make(chan error, 1)
	go func() { broken <- one(ctx) }()
	eventually(t, "the batch to wait for the reactions", func() bool {
		return a.count(t, "select count(*) from pg_locks where relation = 'reactions'::regclass and not granted and database = (select oid from pg_database where datname = current_database())") > 0
	})
	cancel()
	if err := <-broken; err == nil || lineUp(err) {
		t.Errorf("a run that was broken off: %v, want an error", err)
	}
	release()
	if got := a.messagesIn(t, acme); got != left {
		t.Errorf("%d messages after the batch broke off, want the %d from before it", got, left)
	}

	runs := 0
	for err := one(t.Context()); err != nil; err = one(t.Context()) {
		if !lineUp(err) {
			t.Fatal(err)
		}
		now := a.messagesIn(t, acme)
		if now >= left || left-now > 2*batch {
			t.Fatalf("a batch left %d of %d messages, want fewer, and at most %d less", now, left, 2*batch)
		}
		if left = now; runs > before {
			t.Fatal("the removal does not end")
		}
		runs++
	}
	if n := a.count(t, "select count(*) from spaces where id = $1", acme.Id); n != 0 || left != 0 {
		t.Errorf("after the last run %d spaces and, before its last step, %d messages are left", n, left)
	}
	if got := a.jobs(t, "space_files_purge"); len(got) != 1 {
		t.Errorf("%d jobs for the objects of the space, want 1", len(got))
	}
	// Once more, as after a worker that died before it could say that the job was done.
	if err := one(t.Context()); err != nil {
		t.Errorf("the removal of a space that is gone: %v", err)
	}
	if got := a.jobs(t, "space_files_purge"); len(got) != 1 {
		t.Errorf("%d jobs for the objects of the space after another run, want 1", len(got))
	}
	if got := a.messagesIn(t, kept); got != 1 {
		t.Errorf("the other space has %d messages, want 1", got)
	}
}

// Once the removal has begun, nobody restores or exports the space any more, and the API says so instead of pretending
// that there is no such space (docs/specification.md 3.2).
func TestASpaceCannotBeRestoredOnceItsRemovalHasBegun(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.bulk(t, acme, a.mainChannel(t, ada, acme).Id, acme.Membership.MemberId, 7)
	deletion := spacePath(acme, "/deletion")
	created := into[openapi.SpaceDeletion](t, a.call(t, ada, http.MethodPut, deletion, object{"slug": "acme"}), http.StatusCreated)
	if created.PurgeStartedAt != nil {
		t.Errorf("a space deleted just now says that its removal began at %s", created.PurgeStartedAt)
	}

	// A removal that comes too early, such as one queued before an owner restored the space and deleted it again, leaves
	// everything as it is.
	one := a.removal(t, acme, 5, 0)
	if err := one(t.Context()); err != nil {
		t.Fatalf("removal within the grace period: %v", err)
	}
	if got := a.messagesIn(t, acme); got != 7 {
		t.Errorf("%d messages after a removal within the grace period, want 7", got)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil); got.status != http.StatusOK {
		t.Errorf("export within the grace period: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodDelete, deletion, nil); got.status != http.StatusNoContent {
		t.Fatalf("restore within the grace period: status %d, body %q", got.status, got.body)
	}

	a.pastRestoring(t, acme)
	if err := one(t.Context()); !lineUp(err) {
		t.Fatalf("the first batch: %v", err)
	}
	if got := a.call(t, ada, http.MethodDelete, deletion, nil); !got.failed(t, http.StatusConflict, "space_purge_started") {
		t.Errorf("restore after the removal began: status %d, body %q", got.status, got.body)
	}
	if got := a.call(t, ada, http.MethodGet, spacePath(acme, "/export"), nil); !got.failed(t, http.StatusConflict, "space_purge_started") {
		t.Errorf("export after the removal began: status %d, body %q", got.status, got.body)
	}
	if got := into[openapi.SpaceDeletion](t, a.call(t, ada, http.MethodGet, deletion, nil), http.StatusOK); got.PurgeStartedAt == nil {
		t.Error("the deletion does not say that the removal has begun")
	}
	listed := a.spaces(t, ada)
	if len(listed) != 1 || listed[0].Deletion == nil || listed[0].Deletion.PurgeStartedAt == nil {
		t.Errorf("the list of spaces does not say that the removal has begun: %+v", listed)
	}
	if n := a.count(t, "select count(*) from audit_events where space_id = $1 and action = 'space.restored'", acme.Id); n != 1 {
		t.Errorf("%d entries about restoring, want the one from before the removal", n)
	}
}

// An owner restores the space in the last moment, while the removal is about to begin: it waits for them and then
// removes nothing. A pod of the previous release restores without looking at the note; the schema refuses that.
func TestARestoreInTheLastMomentStopsTheRemoval(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.bulk(t, acme, a.mainChannel(t, ada, acme).Id, acme.Membership.MemberId, 3)
	a.pastRestoring(t, acme)

	owner := a.database.Owner(t)
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	restore := "update spaces set deleted_at = null, purge_at = null where id = $1"
	if _, err := tx.Exec(t.Context(), restore, acme.Id); err != nil {
		t.Fatal(err)
	}
	var xid string
	if err := tx.QueryRow(t.Context(), "select pg_current_xact_id()::xid::text").Scan(&xid); err != nil {
		t.Fatal(err)
	}
	one := a.removal(t, acme, 5, 0)
	done := make(chan error, 1)
	go func() { done <- one(context.Background()) }()
	eventually(t, "the removal to wait for the owner", func() bool {
		return a.count(t, "select count(*) from pg_locks where locktype = 'transactionid' and transactionid::text = $1 and not granted", xid) > 0
	})
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Errorf("the removal of a space that was restored: %v", err)
	}
	if n := a.count(t, "select count(*) from spaces where id = $1 and deleted_at is null and purge_started_at is null", acme.Id); n != 1 || a.messagesIn(t, acme) != 3 {
		t.Errorf("the restored space is not as it was: %d messages", a.messagesIn(t, acme))
	}

	a.pastRestoring(t, acme)
	if err := one(t.Context()); !lineUp(err) {
		t.Fatalf("the first batch: %v", err)
	}
	if _, err := owner.Exec(t.Context(), restore, acme.Id); err == nil {
		t.Error("the schema lets a space be restored whose removal has begun")
	}
}

// The deletion of an account takes its member out of a deleted space as well, and removes what goes with the messages in
// another order than a batch does. Both hold the space first, so neither waits for the other halfway.
func TestABatchOfARemovalWaitsForWhoeverHoldsTheSpace(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.bulk(t, acme, a.mainChannel(t, ada, acme).Id, acme.Membership.MemberId, 9)
	a.pastRestoring(t, acme)
	one := a.removal(t, acme, 4, 0)
	if err := one(t.Context()); !lineUp(err) {
		t.Fatalf("the first batch: %v", err)
	}
	left := a.messagesIn(t, acme)

	tx, err := a.database.Owner(t).Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), "update spaces set updated_at = now() where id = $1", acme.Id); err != nil {
		t.Fatal(err)
	}
	var xid string
	if err := tx.QueryRow(t.Context(), "select pg_current_xact_id()::xid::text").Scan(&xid); err != nil {
		t.Fatal(err)
	}
	purge := chat.MessagePurge{Tenants: a.tenants(), Jobs: a.inserter(t), SpaceID: acme.Id, Batch: 4}
	done := make(chan error, 1)
	go func() {
		_, err := purge.Run(context.Background())
		done <- err
	}()
	eventually(t, "the batch to wait for the space", func() bool {
		return a.count(t, "select count(*) from pg_locks where locktype = 'transactionid' and transactionid::text = $1 and not granted", xid) > 0
	})
	// It holds none of the messages meanwhile.
	if _, err := tx.Exec(t.Context(), "select 1 from messages where space_id = $1 for update nowait", acme.Id); err != nil {
		t.Errorf("the batch waits for the space and holds its messages: %v", err)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Errorf("the batch: %v", err)
	}
	if got := a.messagesIn(t, acme); got >= left {
		t.Errorf("%d messages are left after the batch, want fewer than %d", got, left)
	}
}

// The last step of a removal goes on where a statement of its role would have been broken off, as the batches do
// (docs/specification.md 5.5).
func TestTheLastStepOfARemovalHasALimitOfItsOwn(t *testing.T) {
	t.Parallel()
	const limit = time.Second
	a := newLimitedApp(t, 5, config.DatabaseTimeouts{Statement: limit})
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	a.pastRestoring(t, acme)
	// Without messages nothing but the last step touches the pins.
	release := a.hold(t, "pinned_messages in access exclusive mode")
	one := a.removal(t, acme, 5, time.Minute)
	done := make(chan error, 1)
	go func() { done <- one(context.Background()) }()
	select {
	case err := <-done:
		t.Fatalf("the removal ended while a table it needs was locked: %v", err)
	case <-time.After(2 * limit):
	}
	// Meanwhile the step holds the space: an owner who wants it back hears why not, instead of waiting for the lock.
	if got := a.call(t, ada, http.MethodDelete, spacePath(acme, "/deletion"), nil); !got.failed(t, http.StatusConflict, "space_purge_started") {
		t.Errorf("restore during the last step: status %d, body %q", got.status, got.body)
	}
	release()
	if err := <-done; err != nil {
		t.Errorf("removal: %v", err)
	}
	if n := a.count(t, "select count(*) from spaces where id = $1", acme.Id); n != 0 {
		t.Error("the space is still there")
	}
}

// The removal of a deleted channel goes in batches as well, and touches no other channel of the space.
func TestAnInterruptedRemovalOfAChannelGoesOnWhereItStopped(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	acme := a.space(t, ada, "acme")
	main, doomed := a.mainChannel(t, ada, acme), a.channel(t, ada, acme, "doomed", nil)
	author := acme.Membership.MemberId
	a.bulk(t, acme, main.Id, author, 8)
	root := a.say(t, ada, acme, doomed.Id, "root")
	a.bulkReplies(t, acme, doomed.Id, root.Id, author, 13)
	a.bulk(t, acme, doomed.Id, author, 9)
	file := a.upload(t, ada, acme, doomed.Id, "in-channel.txt", []byte("content"))
	a.sayWith(t, ada, acme, doomed.Id, "with a file", file.Id)

	purge := chat.NewPurgeWorker(a.tenants(), a.inserter(t)).WithBatches(5, 0)
	work := func() error {
		return purge.Work(t.Context(), &river.Job[chat.PurgeArgs]{
			JobRow: &rivertype.JobRow{ID: 1}, Args: chat.PurgeArgs{SpaceID: acme.Id, ConversationID: doomed.Id},
		})
	}
	left := a.messagesIn(t, acme)
	if err := work(); err != nil || a.messagesIn(t, acme) != left {
		t.Fatalf("the removal of a channel that is not deleted: %v, %d of %d messages left", err, a.messagesIn(t, acme), left)
	}
	if got := a.call(t, ada, http.MethodDelete, conversationPath(acme, doomed.Id), nil); got.status != http.StatusNoContent {
		t.Fatalf("delete channel: status %d, body %q", got.status, got.body)
	}
	runs := 0
	for err := work(); err != nil; err = work() {
		if !lineUp(err) {
			t.Fatal(err)
		}
		now := a.messagesIn(t, acme)
		if now >= left || left-now > 10 {
			t.Fatalf("a batch left %d of %d messages, want fewer, and at most 10 less", now, left)
		}
		left = now
		runs++
	}
	if runs < 3 {
		t.Errorf("24 messages went in %d batches of at most 10", runs)
	}
	if n := a.count(t, "select count(*) from conversations where id = $1", doomed.Id); n != 0 {
		t.Error("the channel is still there")
	}
	if n := a.count(t, "select count(*) from messages where conversation_id = $1", main.Id); n != 8 {
		t.Errorf("the other channel has %d messages, want 8", n)
	}
	if n := a.count(t, "select count(*) from files where id = $1 and deleted_at is not null and conversation_id is null and message_id is null", file.Id); n != 1 {
		t.Error("the file of the removed channel is not kept as a deleted one")
	}
}

// Several spaces are due and one cannot be removed: the others go, whatever their place in the line, the stuck one
// reports its failure, is tried again and keeps saying that its removal has begun.
func TestASpaceThatCannotBeRemovedDoesNotHoldUpTheOthers(t *testing.T) {
	t.Parallel()
	a := newApp(t)
	ada := a.person(t, "ada")
	stuck := a.space(t, ada, "stuck")
	fine := []openapi.Space{a.space(t, ada, "fine"), a.space(t, ada, "finer"), a.space(t, ada, "finest")}
	// Something still points at the first space that does not go with it. No table of the schema does;
	// this one stands for a mistake in a later migration.
	a.sql(t, "create table left_behind (space_id uuid not null references spaces (id))")
	a.sql(t, "insert into left_behind values ($1)", stuck.Id)
	for _, space := range append([]openapi.Space{stuck}, fine...) {
		a.bulk(t, space, a.mainChannel(t, ada, space).Id, space.Membership.MemberId, 3)
		a.pastRestoring(t, space)
	}
	a.sql(t, "update spaces set deleted_at = now() - interval '33 days', purge_at = now() - interval '3 days' where id = $1", stuck.Id)

	a.startWorker(t)
	eventually(t, "the removal of the spaces beside the stuck one", func() bool {
		return a.count(t, "select count(*) from spaces where id = any($1)", []uuid.UUID{fine[0].Id, fine[1].Id, fine[2].Id}) == 0
	})
	eventually(t, "the report of the failure", func() bool {
		return a.count(t, "select count(*) from river.river_job where kind = 'space_removal' and cardinality(errors) > 0 and args->>'spaceId' = $1", stuck.Id.String()) == 1
	})
	if n := a.count(t, "select count(*) from spaces where id = $1 and purge_started_at is not null", stuck.Id); n != 1 {
		t.Error("the space something still points at is gone, or does not say that its removal has begun")
	}
	eventually(t, "every removal but that of the stuck space to be done", func() bool {
		done := slices.DeleteFunc(a.jobs(t, "space_removal"), func(state string) bool { return state != "completed" })
		return len(done) == len(fine)
	})
}
