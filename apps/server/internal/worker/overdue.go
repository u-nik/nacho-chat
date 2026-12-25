package worker

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
)

// SpacePurgeDelay says for how long the deleted space that has waited longest has been due for its final removal
// (docs/specification.md 5.9): normally up to an hour, until the next look at what is due, and longer while a large
// space is being removed. The alert on an overdue removal watches it. Like Backlog it asks when it is scraped, the
// same on every pod, and a database that does not answer leaves the metric out.
type SpacePurgeDelay struct {
	queries *dbgen.Queries
	delay   *prometheus.Desc
	warned  ops.Seldom
}

func NewSpacePurgeDelay(pool *pgxpool.Pool) *SpacePurgeDelay {
	return &SpacePurgeDelay{
		queries: dbgen.New(pool),
		delay: prometheus.NewDesc(
			"nacho_space_purge_delay_seconds",
			"For how long the deleted Space that has waited longest has been due for its final removal, 0 without one; the same on every pod.",
			nil, nil,
		),
	}
}

func (d *SpacePurgeDelay) Describe(ch chan<- *prometheus.Desc) { ch <- d.delay }

func (d *SpacePurgeDelay) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), backlogTimeout)
	defer cancel()
	seconds, err := d.queries.SpacePurgeDelay(ctx)
	if err != nil {
		if d.warned.Due(time.Now(), backlogWarnings) {
			slog.WarnContext(ctx, "delay of the removal of deleted spaces not read", "error", err)
		}
		return
	}
	ch <- prometheus.MustNewConstMetric(d.delay, prometheus.GaugeValue, seconds)
}
