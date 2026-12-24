package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"

	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
)

// traceparentKey is where the metadata of a job hold the trace of the request that queued it.
const traceparentKey = "traceparent"

// traceJobs carries the trace of the request that queues a job into the job and gives every attempt a span
// below it (docs/specification.md 4.4). A job queued outside of a trace, a periodic one for example, starts
// one of its own. The span names kind, queue and attempt; the error of a failed attempt stays out, it can
// quote what the job handled.
type traceJobs struct{ river.MiddlewareDefaults }

func (*traceJobs) InsertMany(ctx context.Context, manyParams []*rivertype.JobInsertParams,
	doInner func(context.Context) ([]*rivertype.JobInsertResult, error),
) ([]*rivertype.JobInsertResult, error) {
	if traceparent := tracing.Inject(ctx); traceparent != "" {
		for _, params := range manyParams {
			metadata, err := withTraceparent(params.Metadata, traceparent)
			if err != nil {
				return nil, err
			}
			params.Metadata = metadata
		}
	}
	return doInner(ctx)
}

func (*traceJobs) Work(ctx context.Context, job *rivertype.JobRow, doInner func(context.Context) error) error {
	ctx, span := tracing.Tracer().Start(tracing.Extract(ctx, traceparentOf(job.Metadata)), "job "+job.Kind,
		trace.WithSpanKind(trace.SpanKindConsumer),
		trace.WithAttributes(attribute.String("nacho.job.kind", job.Kind), attribute.String("nacho.job.queue", job.Queue),
			attribute.Int("nacho.job.attempt", job.Attempt)))
	defer span.End()
	err := doInner(ctx)
	// A job that waits for later has not failed, and neither has one that goes back because its pod stops (watchJobs).
	var snooze *rivertype.JobSnoozeError
	putBack := queue.Stopped(ctx) && errors.Is(err, context.Canceled)
	if err != nil && !putBack && !errors.As(err, &snooze) {
		span.SetStatus(codes.Error, "")
	}
	return err
}

func withTraceparent(metadata []byte, traceparent string) ([]byte, error) {
	fields := map[string]json.RawMessage{}
	if len(metadata) > 0 {
		if err := json.Unmarshal(metadata, &fields); err != nil {
			return nil, fmt.Errorf("metadata of a job: %w", err)
		}
	}
	value, err := json.Marshal(traceparent)
	if err != nil {
		return nil, err
	}
	fields[traceparentKey] = value
	return json.Marshal(fields)
}

// traceparentOf reads what withTraceparent wrote; metadata without it continue no trace.
func traceparentOf(metadata []byte) string {
	var fields struct {
		Traceparent string `json:"traceparent"`
	}
	if json.Unmarshal(metadata, &fields) != nil {
		return ""
	}
	return fields.Traceparent
}
