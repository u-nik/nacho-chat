package worker

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"

	"github.com/u-nik/nacho-chat/apps/server/internal/tracing"
	"github.com/u-nik/nacho-chat/apps/server/internal/tracing/tracingtest"
)

// insert runs the middleware around an insert of jobs with the given metadata and returns what it stores.
func insert(t *testing.T, ctx context.Context, metadata ...string) []string {
	t.Helper()
	params := make([]*rivertype.JobInsertParams, len(metadata))
	for i, raw := range metadata {
		params[i] = &rivertype.JobInsertParams{Kind: "message_notify", Metadata: []byte(raw)}
	}
	_, err := (&traceJobs{}).InsertMany(ctx, params, func(context.Context) ([]*rivertype.JobInsertResult, error) {
		return nil, nil
	})
	if err != nil {
		t.Fatalf("InsertMany: %v", err)
	}
	stored := make([]string, len(params))
	for i, p := range params {
		stored[i] = string(p.Metadata)
	}
	return stored
}

// A job queued within a trace continues it when it is worked: its span lies below the request that queued
// it, names kind, queue and attempt, and other metadata stay.
func TestJobsContinueTheTraceThatQueuedThem(t *testing.T) {
	recorder := tracingtest.Record(t)
	ctx, request := tracing.Tracer().Start(context.Background(), "POST /api/v1/spaces/{spaceId}/messages")
	stored := insert(t, ctx, `{"unique":"kept"}`, "")
	request.End()

	var fields map[string]string
	if err := json.Unmarshal([]byte(stored[0]), &fields); err != nil || fields["unique"] != "kept" || fields[traceparentKey] == "" {
		t.Fatalf("metadata = %s, %v; want the other field and the trace", stored[0], err)
	}
	if traceparentOf([]byte(stored[1])) != fields[traceparentKey] {
		t.Fatalf("metadata without fields = %s", stored[1])
	}

	var inside trace.SpanContext
	job := &rivertype.JobRow{Kind: "message_notify", Queue: "default", Attempt: 2, Metadata: []byte(stored[0])}
	err := (&traceJobs{}).Work(context.Background(), job, func(ctx context.Context) error {
		inside = trace.SpanContextFromContext(ctx)
		return errors.New("smtp: 550 anna@example.com unknown")
	})
	if err == nil {
		t.Fatal("Work swallowed the error of the job")
	}
	spans := recorder.Ended()
	if len(spans) != 2 {
		t.Fatalf("spans = %d, want the request and the job", len(spans))
	}
	work := spans[1]
	if work.Name() != "job message_notify" || work.Parent().SpanID() != request.SpanContext().SpanID() ||
		work.SpanContext().TraceID() != request.SpanContext().TraceID() {
		t.Errorf("job span %q is not below the request", work.Name())
	}
	if inside.SpanID() != work.SpanContext().SpanID() {
		t.Errorf("the job does not work below its span")
	}
	if work.Status().Code != codes.Error || work.Status().Description != "" || len(work.Events()) != 0 {
		t.Errorf("status = %+v, events %v; want an error without its text", work.Status(), work.Events())
	}
	attributes := map[string]string{}
	for _, attribute := range work.Attributes() {
		attributes[string(attribute.Key)] = attribute.Value.String()
	}
	for key, value := range map[string]string{"nacho.job.kind": "message_notify", "nacho.job.queue": "default", "nacho.job.attempt": "2"} {
		if attributes[key] != value {
			t.Errorf("%s = %q, want %q", key, attributes[key], value)
		}
	}
}

// A job queued outside of a trace, a periodic one for example, starts one of its own; one that waits for
// later has not failed.
func TestJobsWithoutTraceStartOne(t *testing.T) {
	recorder := tracingtest.Record(t)
	stored := insert(t, context.Background(), `{"unique":"kept"}`)
	if stored[0] != `{"unique":"kept"}` {
		t.Fatalf("metadata = %s, want them untouched", stored[0])
	}
	job := &rivertype.JobRow{Kind: "space_purge", Queue: "default", Attempt: 1, Metadata: []byte(stored[0])}
	err := (&traceJobs{}).Work(context.Background(), job, func(context.Context) error {
		return river.JobSnooze(time.Minute)
	})
	var snooze *rivertype.JobSnoozeError
	if !errors.As(err, &snooze) {
		t.Fatalf("Work = %v, want the snooze passed on", err)
	}
	spans := recorder.Ended()
	if len(spans) != 1 || spans[0].Parent().IsValid() || spans[0].Status().Code == codes.Error {
		t.Errorf("spans = %v; want one root span without an error", spans)
	}
}

// A job that goes back into the queue because its pod stops has not failed either; one that gave up for good has.
func TestAJobPutBackByTheStopIsNoErrorInItsTrace(t *testing.T) {
	recorder := tracingtest.Record(t)
	stopped, stop := context.WithCancel(context.Background())
	stop()
	job := &rivertype.JobRow{Kind: "file_scan", Queue: "scans", Attempt: 1}
	broken := errors.New("clamd: i/o timeout")
	for _, result := range []error{broken, river.JobCancel(broken)} {
		err := (&traceJobs{}).Work(stopped, job, func(ctx context.Context) error {
			return (&watchJobs{}).Work(ctx, job, func(context.Context) error { return result })
		})
		if !errors.Is(err, broken) {
			t.Fatalf("Work = %v, want the error passed on", err)
		}
	}
	spans := recorder.Ended()
	if len(spans) != 2 || spans[0].Status().Code == codes.Error || spans[1].Status().Code != codes.Error {
		t.Errorf("spans = %v; want the first without an error, the second with one", spans)
	}
}
