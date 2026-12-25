package db_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/db"
)

func TestATransactionThatEndsInADeadlockRunsOnceMore(t *testing.T) {
	deadlock := fmt.Errorf("lock member: %w", &pgconn.PgError{Code: "40P01"})
	taken := &pgconn.PgError{Code: "23505"}
	for name, test := range map[string]struct {
		results []error
		want    error
	}{
		"goes well":                  {[]error{nil}, nil},
		"goes well the second time":  {[]error{deadlock, nil}, nil},
		"fails in another way":       {[]error{taken}, taken},
		"then fails in another way":  {[]error{deadlock, taken}, taken},
		"a deadlock again":           {[]error{deadlock, deadlock}, deadlock},
		"refused, not by PostgreSQL": {[]error{context.DeadlineExceeded}, context.DeadlineExceeded},
	} {
		t.Run(name, func(t *testing.T) {
			runs := 0
			err := db.Repeat(context.Background(), func() error {
				runs++
				return test.results[runs-1]
			})
			if !errors.Is(err, test.want) || runs != len(test.results) {
				t.Errorf("%d runs ended with %v, want %d and %v", runs, err, len(test.results), test.want)
			}
		})
	}
}

// Whoever asked has gone: nobody waits for the answer of a second run.
func TestATransactionRunsNoSecondTimeForNobody(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	runs := 0
	err := db.Repeat(ctx, func() error {
		runs++
		cancel()
		return &pgconn.PgError{Code: "40P01"}
	})
	if !db.IsDeadlock(err) || runs != 1 {
		t.Errorf("%d runs ended with %v, want one and the deadlock", runs, err)
	}
}
