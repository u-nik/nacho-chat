//go:build integration

package api_test

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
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
	"github.com/u-nik/nacho-chat/apps/server/internal/workflows"
)

// hold locks tables, each lock with its mode, until release is called: whoever needs them waits as behind a statement
// that runs for long.
func (a *app) hold(t *testing.T, locks ...string) (release func()) {
	t.Helper()
	conn := a.database.Owner(t)
	statements := []string{"begin"}
	for _, lock := range locks {
		statements = append(statements, "lock table "+lock)
	}
	for _, statement := range statements {
		if _, err := conn.Exec(context.Background(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	return func() {
		if _, err := conn.Exec(context.Background(), "rollback"); err != nil {
			t.Errorf("release the tables: %v", err)
		}
	}
}

// Whatever runs into the limit for a statement or for a lock tells the client to try again, changes nothing and gives
// its connection back (docs/specification.md 5.5, 5.7).
func TestARequestThatRunsIntoALimitOfTheDatabaseCanBeTriedAgain(t *testing.T) {
	t.Parallel()
	for name, timeouts := range map[string]config.DatabaseTimeouts{
		"statement": {Statement: time.Second},
		"lock":      {Statement: 30 * time.Second, Lock: 500 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			const connections = 2
			a := newLimitedApp(t, connections, timeouts)
			ada := a.person(t, "ada")
			acme := a.space(t, ada, "acme")
			general := a.mainChannel(t, ada, acme)
			clientID := uuid.New()

			release := a.hold(t, "messages in access exclusive mode")
			// More requests than the pool has connections: those behind the first get one once it is given back.
			answers := make(chan answer)
			for range 2 * connections {
				go func() {
					answers <- a.call(t, ada, http.MethodGet, conversationPath(acme, general.Id, "/messages"), nil)
				}()
			}
			refused := []answer{a.post(t, ada, acme, general.Id, clientID, "hello")}
			for range 2 * connections {
				refused = append(refused, <-answers)
			}
			for _, got := range refused {
				if got.status != http.StatusServiceUnavailable || got.errorCode(t) != "temporarily_unavailable" || got.header.Get("Retry-After") != "2" {
					t.Errorf("status %d, Retry-After %q, body %q; want 503 temporarily_unavailable with a time to wait",
						got.status, got.header.Get("Retry-After"), got.body)
				}
			}
			eventually(t, "the return of every connection to the pool", func() bool {
				return a.database.Pool.Stat().AcquiredConns() == 0
			})
			release()

			into[openapi.Message](t, a.post(t, ada, acme, general.Id, clientID, "hello"), http.StatusCreated)
			if got := a.history(t, ada, acme, general.Id, ""); len(got) != 1 || got[0].Body != "hello" {
				t.Errorf("history = %+v, want the message once", got)
			}
		})
	}
}

// What takes long for a good reason has a limit of its own, for its transaction alone: removing for good, retention and
// exports go on where a statement of their role would have been broken off (docs/specification.md 5.5).
func TestWhatTakesLongForAGoodReasonHasALimitOfItsOwn(t *testing.T) {
	t.Parallel()
	const limit = time.Second
	// Enough connections that nothing below waits for one instead of for a table.
	a := newLimitedApp(t, 20, config.DatabaseTimeouts{Statement: limit})
	ada, bob, cem := a.person(t, "ada"), a.person(t, "bob"), a.person(t, "cem")
	// The space that is removed is not ada's: her export reads each of her spaces in several transactions and is broken
	// off if one goes in between.
	acme, gone, bobs := a.space(t, ada, "acme"), a.space(t, cem, "gone"), a.space(t, ada, "bobs")
	a.join(t, ada, bobs, bob, "member")
	general := a.mainChannel(t, ada, acme)
	a.say(t, ada, acme, general.Id, "hello")
	a.sql(t, "update spaces set deleted_at = now() - interval '31 days', purge_at = now() - interval '1 day' where id = $1", gone.Id)
	if got := a.deleteAccount(t, bob, bob.email); got.status >= http.StatusBadRequest {
		t.Fatalf("delete the account: status %d, body %q", got.status, got.body)
	}

	jobs, err := worker.NewInserter(a.database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	tenants := tenant.New(a.database.Pool, events.NewPublisher(a.bus, prometheus.NewRegistry()))
	export := func(path string) func(ctx context.Context) error {
		return func(context.Context) error {
			if got := a.call(t, ada, http.MethodGet, path, nil); got.status != http.StatusOK {
				return errors.New(string(got.body))
			}
			return nil
		}
	}
	row := &rivertype.JobRow{ID: 1}
	long := map[string]func(ctx context.Context) error{
		"removal of a space": func(ctx context.Context) error {
			return spaces.NewRemovalWorker(tenants, jobs).Work(ctx, &river.Job[spaces.RemovalArgs]{
				JobRow: row, Args: spaces.RemovalArgs{SpaceID: gone.Id},
			})
		},
		"removal of a channel": func(ctx context.Context) error {
			return chat.NewPurgeWorker(tenants, jobs).Work(ctx, &river.Job[chat.PurgeArgs]{
				JobRow: row, Args: chat.PurgeArgs{SpaceID: acme.Id, ConversationID: general.Id},
			})
		},
		"deletion of an account": func(context.Context) error { return a.finishDeletion(t, bob) },
		"what is left of left channels": func(ctx context.Context) error {
			return chat.NewLeftChannelCleanupWorker(a.chat(t)).Work(ctx, &river.Job[chat.LeftChannelCleanupArgs]{JobRow: row})
		},
		"old notifications": func(ctx context.Context) error {
			return chat.NewNotificationCleanupWorker(a.chat(t)).Work(ctx, &river.Job[chat.NotificationCleanupArgs]{JobRow: row})
		},
		"files": func(ctx context.Context) error {
			return chat.NewFileCleanupWorker(a.chat(t)).Work(ctx, &river.Job[chat.FileCleanupArgs]{JobRow: row})
		},
		"runs of workflows": func(ctx context.Context) error {
			service := workflows.NewService(tenants, jobs, a.chat(t), a.public)
			return workflows.NewRunCleanupWorker(service).Work(ctx, &river.Job[workflows.RunCleanupArgs]{JobRow: row})
		},
		"invitations": func(ctx context.Context) error {
			return spaces.NewInvitationCleanupWorker(tenants).Work(ctx, &river.Job[spaces.InvitationCleanupArgs]{JobRow: row})
		},
		"answer addresses of commands": func(ctx context.Context) error {
			return spaces.NewCommandResponseCleanupWorker(tenants).Work(ctx, &river.Job[spaces.CommandResponseCleanupArgs]{JobRow: row})
		},
		"emoji": func(ctx context.Context) error {
			return spaces.NewEmojiCleanupWorker(tenants).Work(ctx, &river.Job[spaces.EmojiCleanupArgs]{JobRow: row})
		},
		"export of an account": export("/api/v1/account/export"),
		"export of a space":    export(spacePath(acme, "/export")),
	}

	release := a.hold(t,
		"conversations, messages, thread_subscriptions, notifications, workflow_runs, command_responses, custom_emoji, files in access exclusive mode",
		// The policy of the spaces reads these, before a job can set its limit: only changing them waits.
		"invitations, channel_invitations in exclusive mode")
	type result struct {
		name string
		err  error
	}
	results := make(chan result, len(long))
	for name, work := range long {
		go func() {
			// A call that fails the test ends this goroutine: without an answer, the test would wait until its time is up.
			err := errors.New("ended without a result")
			defer func() { results <- result{name, err} }()
			err = work(context.Background())
		}()
	}
	eventually(t, "everything to wait for a table", func() bool {
		return a.count(t, `select count(distinct pid) from pg_locks
			where not granted and database = (select oid from pg_database where datname = current_database())`) == len(long)
	})
	// An ordinary statement is broken off meanwhile, and by then everything else has waited for as long.
	_, err = a.database.Pool.Exec(context.Background(), "select count(*) from messages")
	var refused *pgconn.PgError
	if !errors.As(err, &refused) || refused.Code != "57014" {
		t.Errorf("an ordinary statement: %v, want it broken off at the limit", err)
	}
	select {
	case early := <-results:
		t.Errorf("%s ended while its table was locked: %v", early.name, early.err)
		results <- early
	case <-time.After(limit / 2):
	}
	release()
	for range long {
		if got := <-results; got.err != nil {
			t.Errorf("%s: %v", got.name, got.err)
		}
	}
	var after string
	if err := a.database.Pool.QueryRow(context.Background(), "show statement_timeout").Scan(&after); err != nil || after != "1s" {
		t.Errorf("statement timeout afterwards = %q (%v), want that of the role", after, err)
	}
}
