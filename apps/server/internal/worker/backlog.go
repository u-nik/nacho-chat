package worker

import (
	"context"
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
)

const (
	// backlogTimeout is how long a scrape waits for the count.
	backlogTimeout = 2 * time.Second
	// BacklogLimit is where the count of a queue stops: from there on the number says "at least". It keeps
	// the count cheap however far a queue has fallen behind.
	BacklogLimit = 10_000
	// backlogWarnings is how often at most a pod says that it could not count: every scrape would.
	backlogWarnings = time.Minute
)

// Backlog says how many jobs are ready and wait for a worker, by queue: what the worker role scales on
// (docs/specification.md 7.1). A job that runs, that waits for its time or for its next attempt does not
// count. Every pod counts the jobs of the whole queue, so whoever reads the metric takes the highest value
// of the pods, never their sum.
//
// The queue of the search engine is not in it: its jobs wait for an engine that is away, and more pods would not bring
// that back. SearchEngineDelay says how far behind it is.
//
// It counts when it is scraped. A database that does not answer leaves the metric out: no number is better
// than one that is not true, and an autoscaler that misses a metric does not scale down.
type Backlog struct {
	pool    *pgxpool.Pool
	queues  []string
	query   string
	waiting *prometheus.Desc
	warned  ops.Seldom
}

func NewBacklog(pool *pgxpool.Pool) *Backlog {
	counted := queues()
	delete(counted, chat.QueueSearch)
	return &Backlog{
		pool:   pool,
		queues: slices.Sorted(maps.Keys(counted)),
		// One index scan per queue, cut off at the limit (river_job_prioritized_fetching_index). A job that comes back
		// within seconds, such as a call that waits for its turn, is available already but not due yet.
		query: `select q.name,
       (select count(*) from (select 1 from ` + pgx.Identifier{db.JobSchema, "river_job"}.Sanitize() + ` j
                              where j.state = 'available' and j.queue = q.name and j.scheduled_at <= now()
                              limit $2) ready)
from unnest($1::text[]) as q (name)`,
		waiting: prometheus.NewDesc(
			"nacho_jobs_waiting",
			"Jobs that are ready and wait for a worker, by queue; the same on every pod, and at most 10000.",
			[]string{"queue"}, nil,
		),
	}
}

func (b *Backlog) Describe(ch chan<- *prometheus.Desc) { ch <- b.waiting }

func (b *Backlog) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), backlogTimeout)
	defer cancel()
	counts, err := b.count(ctx)
	if err != nil {
		if b.warned.Due(time.Now(), backlogWarnings) {
			slog.WarnContext(ctx, "waiting jobs not counted", "error", err)
		}
		return
	}
	for _, queue := range b.queues {
		ch <- prometheus.MustNewConstMetric(b.waiting, prometheus.GaugeValue, float64(counts[queue]), queue)
	}
}

func (b *Backlog) count(ctx context.Context) (map[string]int64, error) {
	rows, err := b.pool.Query(ctx, b.query, b.queues, BacklogLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := make(map[string]int64, len(b.queues))
	for rows.Next() {
		var (
			queue string
			ready int64
		)
		if err := rows.Scan(&queue, &ready); err != nil {
			return nil, err
		}
		counts[queue] = ready
	}
	return counts, rows.Err()
}
