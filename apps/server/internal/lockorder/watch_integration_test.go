//go:build integration

package lockorder_test

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

const (
	lockSpace   = "-- name: LockTheSpace :exec\nselect 1 from spaces where id = $1 for update"
	lockMember  = "-- name: LockTheMember :exec\nselect 1 from memberships where space_id = $1 and id = $2 for update"
	nobody      = "00000000-0000-7000-8000-000000000001"
	runsWrongly = "NACHO_TEST_WRONG_ORDER"
)

// inTx runs statements in a transaction on the pool of a test, and takes it back.
func inTx(t *testing.T, database *testenv.DB, statements ...string) {
	t.Helper()
	ctx := context.Background()
	tx, err := database.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, statement := range statements {
		args := []any{nobody, nobody}
		if _, err := tx.Exec(ctx, statement, args[:strings.Count(statement, "$")]...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
}

// Every test with a database of testenv fails when a transaction locks in the wrong order. The one that does so is
// TestATransactionInTheWrongOrder, in a run of its own.
func TestAWrongOrderFailsTheTest(t *testing.T) {
	t.Parallel()
	run := exec.Command(os.Args[0], "-test.run=^TestATransactionInTheWrongOrder$", "-test.v")
	run.Env = append(os.Environ(), runsWrongly+"=1")
	output, err := run.CombinedOutput()
	if err == nil {
		t.Fatalf("a test whose transaction locks in the wrong order passed:\n%s", output)
	}
	const want = "order of locks: LockTheSpace locks spaces after LockTheMember locked memberships"
	if !strings.Contains(string(output), want) || strings.Count(string(output), "order of locks:") != 1 {
		t.Errorf("the test failed with\n%s\nwant only %q", output, want)
	}
}

func TestATransactionInTheWrongOrder(t *testing.T) {
	t.Parallel()
	if os.Getenv(runsWrongly) == "" {
		t.Skip("run by TestAWrongOrderFailsTheTest")
	}
	inTx(t, testenv.Database(t), lockMember, lockSpace)
}

func TestTheRightOrderPasses(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	inTx(t, database, lockSpace, lockMember)
	// The end of a transaction gives its locks back: the next one on the same connection begins anew.
	inTx(t, database, lockSpace)
	// What a test itself does without a name is its own affair.
	inTx(t, database, strings.SplitAfterN(lockMember, "\n", 2)[1], strings.SplitAfterN(lockSpace, "\n", 2)[1])
}
