//go:build integration

package searchengine_test

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/opensearch"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// itself is the engine of the test run, for what Nacho never asks of it.
func itself(t *testing.T) *opensearch.Client {
	t.Helper()
	address, err := url.Parse(os.Getenv("NACHO_TEST_OPENSEARCH_URL"))
	if err != nil {
		t.Fatal(err)
	}
	return opensearch.New(opensearch.Config{URL: address})
}

// An index can be there while its shards are not, as when the disk that held one of them is lost.
func TestAnIndexWithoutItsShardsIsNotWhole(t *testing.T) {
	t.Parallel()
	engine := testenv.SearchEngine(t)
	index, err := engine.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	found := func() searchengine.Condition {
		t.Helper()
		condition, err := engine.Inspect(t.Context(), index)
		if err != nil {
			t.Fatal(err)
		}
		return condition
	}
	if got := found(); !got.Whole || !got.Writable || got.Published {
		t.Fatalf("a new index is found as %+v", got)
	}
	client := itself(t)
	nowhere := map[string]any{"index.routing.allocation.require._name": "nobody"}
	if err := errors.Join(
		client.Do(t.Context(), http.MethodPost, index+"/_close", nil, nil, nil),
		client.Do(t.Context(), http.MethodPut, index+"/_settings", nil, nowhere, nil),
		client.Do(t.Context(), http.MethodPost, index+"/_open", url.Values{"wait_for_active_shards": {"0"}}, nil, nil),
	); err != nil {
		t.Fatal(err)
	}
	if got := found(); got.Whole || !got.Writable {
		t.Errorf("an index without its shards is found as %+v", got)
	}
}

// A deleted message leaves the disk as well, however few there are (docs/specification.md 3.35): what searches do not find
// any more is not enough.
func TestRemovedDocumentsLeaveTheDisk(t *testing.T) {
	t.Parallel()
	engine := testenv.SearchEngine(t)
	index, err := engine.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	space, harvest := uuid.New(), []searchengine.Word{{Text: "harvest", Place: 1}}
	var documents []searchengine.Document
	for range 200 {
		documents = append(documents, searchengine.Document{
			ID: uuid.Must(uuid.NewV7()), Space: space, Conversation: space, Author: space, At: time.Now(), Revision: 1,
			Own: searchengine.Text{Written: "harvest", German: harvest, English: harvest},
		})
	}
	if err := engine.Write(t.Context(), index, documents, space, nil); err != nil {
		t.Fatal(err)
	}
	if err := engine.Publish(t.Context(), index); err != nil {
		t.Fatal(err)
	}
	// One is deleted, one is written anew.
	changed := documents[1]
	changed.Revision = 2
	if err := engine.Write(t.Context(), index, []searchengine.Document{changed}, space, []uuid.UUID{documents[0].ID}); err != nil {
		t.Fatal(err)
	}
	if err := engine.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	client := itself(t)
	docs := func() (there, deleted int64) {
		t.Helper()
		var stats struct {
			All struct {
				Primaries struct {
					Docs struct{ Count, Deleted int64 }
				}
			} `json:"_all"`
		}
		if err := client.Do(t.Context(), http.MethodGet, index+"/_stats/docs", nil, nil, &stats); err != nil {
			t.Fatal(err)
		}
		return stats.All.Primaries.Docs.Count, stats.All.Primaries.Docs.Deleted
	}
	if there, deleted := docs(); there != 199 || deleted == 0 {
		t.Fatalf("%d documents and %d removed ones: the test shows nothing", there, deleted)
	}
	// OpenSearch lets go of them half a minute after their removal; the job comes every hour.
	for end := time.Now().Add(90 * time.Second); ; time.Sleep(2 * time.Second) {
		if err := engine.Expunge(t.Context(), index); err != nil {
			t.Fatal(err)
		}
		there, deleted := docs()
		if there == 199 && deleted == 0 {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("after a minute and a half there are %d documents and %d removed ones", there, deleted)
		}
	}
}
