//go:build integration

package db_test

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// Two transactions that lock two rows the other way round: PostgreSQL ends one of them, which runs once more. Neither
// caller notices, and the metric has counted it.
func TestTwoTransactionsInACircleBothGoThrough(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	database := testenv.Database(t)
	first, second := "00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"
	for _, id := range []string{first, second} {
		if _, err := database.Owner(t).Exec(ctx, "insert into accounts (id, email) values ($1, $2)", id, id+"@example.com"); err != nil {
			t.Fatal(err)
		}
	}

	const lock = "select 1 from accounts where id = $1 for update"
	// Each waits until the other holds its first row as well, but only in its first run.
	var both sync.WaitGroup
	both.Add(2)
	runs, results := make([]int, 2), make([]error, 2)
	var done sync.WaitGroup
	for i, order := range [][]string{{first, second}, {second, first}} {
		done.Add(1)
		go func() {
			defer done.Done()
			results[i] = db.InTx(ctx, database.Pool, func(tx pgx.Tx) error {
				runs[i]++
				if _, err := tx.Exec(ctx, lock, order[0]); err != nil {
					return err
				}
				if runs[i] == 1 {
					both.Done()
					both.Wait()
				}
				_, err := tx.Exec(ctx, lock, order[1])
				return err
			})
		}()
	}
	done.Wait()
	for i, err := range results {
		if err != nil {
			t.Errorf("transaction %d: %v", i+1, err)
		}
	}
	slices.Sort(runs)
	if !slices.Equal(runs, []int{1, 2}) {
		t.Errorf("the transactions ran %v times, want one of them twice", runs)
	}
	const want = `
# HELP nacho_db_deadlocks_total Transactions that PostgreSQL ended because they and others waited for each other. The server runs its own once more.
# TYPE nacho_db_deadlocks_total counter
nacho_db_deadlocks_total{role="api"} 1
`
	if err := testutil.CollectAndCompare(db.PoolMetrics(database.Pool, "api"), strings.NewReader(want), "nacho_db_deadlocks_total"); err != nil {
		t.Error(err)
	}
}
