package worker

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
)

// SpacePurgeDelay says for how long the deleted space that has waited longest has been due for its final removal
// (docs/specification.md 5.9): normally up to an hour, until the next look at what is due, and longer while a large
// space is being removed. The alert on an overdue removal watches it. Like Backlog it asks when it is scraped, the
// same on every pod, and a database that does not answer leaves the metric out.
type SpacePurgeDelay struct {
	overdue
}

func NewSpacePurgeDelay(pool *pgxpool.Pool) *SpacePurgeDelay {
	return &SpacePurgeDelay{overdue{
		read: dbgen.New(pool).SpacePurgeDelay, what: "removal of deleted spaces",
		delay: prometheus.NewDesc(
			"nacho_space_purge_delay_seconds",
			"For how long the deleted Space that has waited longest has been due for its final removal, 0 without one; the same on every pod.",
			nil, nil,
		),
	}}
}

// RetentionDelay says for how long the message that has waited longest should have been deleted, because its period is
// over (docs/specification.md 3.35): normally up to an hour, until the next look at what is due, and longer while a
// first run has much to delete. It asks as SpacePurgeDelay does.
type RetentionDelay struct {
	overdue
}

func NewRetentionDelay(pool *pgxpool.Pool) *RetentionDelay {
	return &RetentionDelay{overdue{
		read: dbgen.New(pool).RetentionDelay, what: "deletion of expired messages",
		delay: prometheus.NewDesc(
			"nacho_retention_delay_seconds",
			"For how long the message that has waited longest should have been deleted by retention, 0 without one; the same on every pod.",
			nil, nil,
		),
	}}
}

// SelfDeletingDelay says for how long the self-deleting message that has waited longest should have been gone
// (docs/specification.md 3.7): normally the moment until its job runs. It asks as SpacePurgeDelay does.
type SelfDeletingDelay struct {
	overdue
}

func NewSelfDeletingDelay(pool *pgxpool.Pool) *SelfDeletingDelay {
	return &SelfDeletingDelay{overdue{
		read: dbgen.New(pool).SelfDeletingDelay, what: "deletion of self-deleting messages",
		delay: prometheus.NewDesc(
			"nacho_self_deleting_delay_seconds",
			"For how long the self-deleting message that has waited longest should have been deleted, 0 without one; the same on every pod.",
			nil, nil,
		),
	}}
}

// SearchEngineDelay says for how long the index of the search engine has been behind (docs/specification.md 5.11): a few
// seconds normally. While there is no complete index it says for how long building it has made no progress. It asks as
// SpacePurgeDelay does; only an installation with a search engine has it.
type SearchEngineDelay struct {
	overdue
}

func NewSearchEngineDelay(pool *pgxpool.Pool) *SearchEngineDelay {
	started := time.Now()
	return &SearchEngineDelay{overdue{
		read: func(ctx context.Context) (float64, error) { return chat.SearchEngineDelay(ctx, pool, started) },
		what: "index of the search engine",
		delay: prometheus.NewDesc(
			"nacho_search_engine_delay_seconds",
			"For how long the index of the search engine has been behind the messages, or its building without progress, 0 if neither; about the same on every pod.",
			nil, nil,
		),
	}}
}

// overdue is a delay the database tells whenever somebody asks.
type overdue struct {
	read   func(context.Context) (float64, error)
	what   string
	delay  *prometheus.Desc
	warned ops.Seldom
}

func (d *overdue) Describe(ch chan<- *prometheus.Desc) { ch <- d.delay }

func (d *overdue) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), backlogTimeout)
	defer cancel()
	seconds, err := d.read(ctx)
	if err != nil {
		if d.warned.Due(time.Now(), backlogWarnings) {
			slog.WarnContext(ctx, "delay not read", "of", d.what, "error", err)
		}
		return
	}
	ch <- prometheus.MustNewConstMetric(d.delay, prometheus.GaugeValue, seconds)
}
