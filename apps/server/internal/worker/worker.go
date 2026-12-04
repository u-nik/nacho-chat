// Package worker runs the jobs of the queue in PostgreSQL (River). A job that follows from a change is
// inserted in the transaction of that change and defined next to it; periodic jobs are listed here.
package worker

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

const (
	sessionCleanupInterval = time.Hour
	sessionCleanupTimeout  = time.Minute
	stopTimeout            = 30 * time.Second
)

// SessionCleanupArgs removes sessions whose refresh token has run out. Nothing accepts them any more; the
// job only keeps the table small.
type SessionCleanupArgs struct{}

func (SessionCleanupArgs) Kind() string { return "session_cleanup" }

type sessionCleanupWorker struct {
	river.WorkerDefaults[SessionCleanupArgs]
	queries *dbgen.Queries
}

func (w *sessionCleanupWorker) Timeout(*river.Job[SessionCleanupArgs]) time.Duration {
	return sessionCleanupTimeout
}

func (w *sessionCleanupWorker) Work(ctx context.Context, _ *river.Job[SessionCleanupArgs]) error {
	removed, err := w.queries.DeleteExpiredSessions(ctx)
	if err != nil {
		return fmt.Errorf("delete expired sessions: %w", err)
	}
	if removed > 0 {
		slog.InfoContext(ctx, "expired sessions removed", "count", removed)
	}
	return nil
}

// NewInserter builds a job client that only inserts. api queues with it what follows from a change.
func NewInserter(pool *pgxpool.Pool) (*river.Client[pgx.Tx], error) {
	return river.NewClient(riverpgxv5.New(pool), &river.Config{Schema: db.JobSchema, Logger: slog.Default()})
}

// NewClient builds the job client of the worker role.
func NewClient(pool *pgxpool.Pool, idp auth.IdentityProvider, box *secret.Box) (*river.Client[pgx.Tx], error) {
	workers := river.NewWorkers()
	if err := river.AddWorkerSafely(workers, &sessionCleanupWorker{queries: dbgen.New(pool)}); err != nil {
		return nil, err
	}
	if err := river.AddWorkerSafely(workers, auth.NewProviderLogoutWorker(idp, box)); err != nil {
		return nil, err
	}
	return river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema:  db.JobSchema,
		Logger:  slog.Default(),
		Queues:  map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 10}},
		Workers: workers,
		PeriodicJobs: []*river.PeriodicJob{
			river.NewPeriodicJob(
				river.PeriodicInterval(sessionCleanupInterval),
				func() (river.JobArgs, *river.InsertOpts) {
					// Several worker pods and restarts must not queue the same run twice.
					return SessionCleanupArgs{}, &river.InsertOpts{UniqueOpts: river.UniqueOpts{ByPeriod: sessionCleanupInterval}}
				},
				&river.PeriodicJobOpts{RunOnStart: true},
			),
		},
	})
}

// Run works jobs until ctx ends, then lets running jobs finish.
func Run(ctx context.Context, client *river.Client[pgx.Tx]) error {
	// The client must outlive ctx: cancelling its start context would cancel running jobs.
	if err := client.Start(context.WithoutCancel(ctx)); err != nil {
		return fmt.Errorf("start job client: %w", err)
	}
	<-ctx.Done()
	stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), stopTimeout)
	defer cancel()
	if err := client.Stop(stopCtx); err != nil {
		return fmt.Errorf("stop job client: %w", err)
	}
	return nil
}
