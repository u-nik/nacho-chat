package worker

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
)

// DiscardedWindow is how far back Discarded looks: an alert on the metric lasts this long after the last
// job the queue gave up on, unless somebody runs the job again.
const DiscardedWindow = 24 * time.Hour

// Discarded says how many jobs the queue gave up on after their last attempt, by kind, within
// DiscardedWindow (docs/spezifikation.md 5.9). Such a job does nothing more by itself; the alert on this
// metric tells somebody to look. Like Backlog it counts the whole queue when it is scraped, the same on
// every pod, and a kind without such jobs is not named. A database that does not answer leaves the metric
// out.
type Discarded struct {
	pool      *pgxpool.Pool
	query     string
	discarded *prometheus.Desc
	warned    ops.Seldom
}

func NewDiscarded(pool *pgxpool.Pool) *Discarded {
	return &Discarded{
		pool: pool,
		// river_job_state_and_finalized_at_index holds exactly these rows.
		query: `select kind, count(*)
from ` + pgx.Identifier{db.JobSchema, "river_job"}.Sanitize() + `
where state = 'discarded'
  and finalized_at > now() - make_interval(secs => $1)
group by kind`,
		discarded: prometheus.NewDesc(
			"nacho_jobs_discarded",
			"Jobs the queue gave up on after their last attempt within the last 24 hours, by kind; the same on every pod.",
			[]string{"kind"}, nil,
		),
	}
}

func (d *Discarded) Describe(ch chan<- *prometheus.Desc) { ch <- d.discarded }

func (d *Discarded) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), backlogTimeout)
	defer cancel()
	counts, err := d.count(ctx)
	if err != nil {
		if d.warned.Due(time.Now(), backlogWarnings) {
			slog.WarnContext(ctx, "discarded jobs not counted", "error", err)
		}
		return
	}
	for kind, n := range counts {
		ch <- prometheus.MustNewConstMetric(d.discarded, prometheus.GaugeValue, float64(n), kind)
	}
}

func (d *Discarded) count(ctx context.Context) (map[string]int64, error) {
	rows, err := d.pool.Query(ctx, d.query, DiscardedWindow.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int64{}
	for rows.Next() {
		var (
			kind string
			n    int64
		)
		if err := rows.Scan(&kind, &n); err != nil {
			return nil, err
		}
		counts[kind] = n
	}
	return counts, rows.Err()
}
