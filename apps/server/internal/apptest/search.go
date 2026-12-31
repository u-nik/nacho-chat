//go:build integration

package apptest

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// NewDomainWithSearchEngine is NewDomain for an installation with this search engine beside PostgreSQL (testenv.SearchEngine).
// Its index is written only when the test says so (Index, WriteIndex): no worker runs.
func NewDomainWithSearchEngine(t *testing.T, engine *searchengine.Engine) *Domain {
	t.Helper()
	a := New(t, "https://app.nacho.example", testenv.Database(t), func(deps *api.Dependencies) { deps.SearchEngine = engine })
	services, err := api.NewServices(a.Deps)
	if err != nil {
		t.Fatal(err)
	}
	return &Domain{App: a, Services: services}
}

// Index brings the index of the search engine up to date, as the running jobs would, and has searches go to it. After
// statements of the test (SQL) it is built anew: no job knows what they changed. Without an engine there is none.
func (d *Domain) Index(t *testing.T) {
	t.Helper()
	if d.Deps.SearchEngine == nil {
		return
	}
	if d.behind {
		d.SQL(t, "update search_engine set index_name = null, complete = false")
		d.behind = false
	}
	chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
	d.LookAfterIndex(t)
	d.WriteIndex(t)
	d.ShowIndex(t)
	if !d.Deps.SearchEngine.Ready() {
		t.Fatal("the search engine is not ready although everything is written")
	}
}

// LookAfterIndex works the job that keeps the index, until it has nothing left to do.
func (d *Domain) LookAfterIndex(t *testing.T) {
	t.Helper()
	worker := chat.NewSearchEngineWorker(d.Chat)
	for {
		err := worker.Work(t.Context(), &river.Job[chat.SearchEngineArgs]{JobRow: &rivertype.JobRow{ID: 1, Attempt: 1}})
		if snooze := (&river.JobSnoozeError{}); errors.As(err, &snooze) {
			continue
		}
		if err != nil {
			t.Fatalf("look after the index: %v", err)
		}
		return
	}
}

// WriteIndex works the queued jobs that write messages to the index, in the order in which they were queued.
func (d *Domain) WriteIndex(t *testing.T) {
	t.Helper()
	worker := chat.NewSearchWriteWorker(d.Chat)
	for _, job := range d.IndexJobs(t) {
		if err := worker.Work(t.Context(), job); err != nil {
			t.Fatalf("write to the index: %v", err)
		}
		if _, err := d.Owner(t).Exec(t.Context(), "update river.river_job set state = 'completed', finalized_at = now() where id = $1", job.ID); err != nil {
			t.Fatal(err)
		}
	}
}

// IndexJobs are the queued jobs that write messages to the index.
func (d *Domain) IndexJobs(t *testing.T) []*river.Job[chat.SearchWriteArgs] {
	t.Helper()
	rows, err := d.Owner(t).Query(context.Background(),
		"select id, args from river.river_job where kind = 'search_write' and finalized_at is null order by id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var jobs []*river.Job[chat.SearchWriteArgs]
	for rows.Next() {
		job := &river.Job[chat.SearchWriteArgs]{JobRow: &rivertype.JobRow{Attempt: 1}}
		var args []byte
		if err := errors.Join(rows.Scan(&job.ID, &args), json.Unmarshal(args, &job.Args)); err != nil {
			t.Fatal(err)
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return jobs
}

// ShowIndex shows searches at once what is written, which takes a second otherwise, and looks whether they may go to
// the index.
func (d *Domain) ShowIndex(t *testing.T) {
	t.Helper()
	if err := d.Deps.SearchEngine.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	chat.LookAtSearchEngine(t.Context(), d.Deps.Pool, d.Deps.SearchEngine)
}
