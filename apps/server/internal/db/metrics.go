package db

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
)

// poolTracer watches a pool: what runs on its connections, how often that ends in a deadlock, and how long callers wait
// for a connection. The statistics of pgx know only waits that ended with one, and only once they have. In a pool that
// is stuck, those are none.
type poolTracer struct {
	watchers  []pgx.QueryTracer
	waits     waits
	deadlocks atomic.Int64
}

func (t *poolTracer) TraceQueryStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	for _, watcher := range t.watchers {
		ctx = watcher.TraceQueryStart(ctx, conn, data)
	}
	return ctx
}

func (t *poolTracer) TraceQueryEnd(ctx context.Context, conn *pgx.Conn, data pgx.TraceQueryEndData) {
	if IsDeadlock(data.Err) {
		t.deadlocks.Add(1)
	}
	for _, watcher := range t.watchers {
		watcher.TraceQueryEnd(ctx, conn, data)
	}
}

func (t *poolTracer) TraceAcquireStart(ctx context.Context, _ *pgxpool.Pool, _ pgxpool.TraceAcquireStartData) context.Context {
	t.waits.change(time.Now(), 1)
	return ctx
}

func (t *poolTracer) TraceAcquireEnd(context.Context, *pgxpool.Pool, pgxpool.TraceAcquireEndData) {
	t.waits.change(time.Now(), -1)
}

// waits adds up how long callers have waited, those who still do included. Its growth per second is therefore how many
// wait at a time.
type waits struct {
	mu      sync.Mutex
	waiting int
	total   time.Duration
	since   time.Time
}

func (w *waits) change(now time.Time, by int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.settle(now)
	w.waiting += by
}

func (w *waits) sum(now time.Time) time.Duration {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.settle(now)
	return w.total
}

// settle books the time since the last change. Callers read the clock before they hold the lock, so one can arrive with
// a time that has already been booked.
func (w *waits) settle(now time.Time) {
	if passed := now.Sub(w.since); passed > 0 {
		w.total += time.Duration(w.waiting) * passed
		w.since = now
	}
}

// poolCollector reports a pool at the time of a scrape (docs/specification.md 4.4).
type poolCollector struct {
	pool        *pgxpool.Pool
	tracer      *poolTracer
	connections *prometheus.Desc
	largest     *prometheus.Desc
	waited      *prometheus.Desc
	deadlocks   *prometheus.Desc
}

// PoolMetrics describes the pool of a role, which must come from Open.
func PoolMetrics(pool *pgxpool.Pool, role string) prometheus.Collector {
	labels := prometheus.Labels{"role": role}
	collector := &poolCollector{
		pool: pool,
		connections: prometheus.NewDesc("nacho_db_connections",
			"Connections in the pool of the role: in_use, those being opened included, or idle.", []string{"state"}, labels),
		largest: prometheus.NewDesc("nacho_db_connections_max",
			"Connections that the pool of the role opens at most.", nil, labels),
		waited: prometheus.NewDesc("nacho_db_connection_wait_seconds_total",
			"Time spent waiting for a connection of the pool, added up over everyone who waits. Its rate is how many wait at a time.",
			nil, labels),
		deadlocks: prometheus.NewDesc("nacho_db_deadlocks_total",
			"Transactions that PostgreSQL ended because they and others waited for each other. The server runs its own once more.", nil, labels),
	}
	collector.tracer, _ = pool.Config().ConnConfig.Tracer.(*poolTracer)
	return collector
}

func (c *poolCollector) Describe(descs chan<- *prometheus.Desc) {
	descs <- c.connections
	descs <- c.largest
	descs <- c.waited
	descs <- c.deadlocks
}

func (c *poolCollector) Collect(metrics chan<- prometheus.Metric) {
	stat := c.pool.Stat()
	inUse := stat.AcquiredConns() + stat.ConstructingConns()
	metrics <- prometheus.MustNewConstMetric(c.connections, prometheus.GaugeValue, float64(inUse), "in_use")
	metrics <- prometheus.MustNewConstMetric(c.connections, prometheus.GaugeValue, float64(stat.IdleConns()), "idle")
	metrics <- prometheus.MustNewConstMetric(c.largest, prometheus.GaugeValue, float64(stat.MaxConns()))
	if c.tracer != nil {
		metrics <- prometheus.MustNewConstMetric(c.waited, prometheus.CounterValue, c.tracer.waits.sum(time.Now()).Seconds())
		metrics <- prometheus.MustNewConstMetric(c.deadlocks, prometheus.CounterValue, float64(c.tracer.deadlocks.Load()))
	}
}
