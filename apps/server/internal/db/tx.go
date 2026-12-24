package db

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// deadlockDetected is the SQLSTATE of a transaction that PostgreSQL ended because it and another one waited for each
// other.
const deadlockDetected = "40P01"

// IsDeadlock reports whether PostgreSQL ended the transaction because of a deadlock.
func IsDeadlock(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == deadlockDetected
}

// InTx runs fn in a transaction and commits it unless fn returns an error, like pgx.BeginFunc. A transaction that ends
// in a deadlock runs once more (Repeat), so fn may run twice.
func InTx(ctx context.Context, pool *pgxpool.Pool, fn func(tx pgx.Tx) error) error {
	return Repeat(ctx, func() error { return pgx.BeginFunc(ctx, pool, fn) })
}

// repeatPause is how long a transaction that ended in a deadlock lets the other one go ahead. Without it, the second run
// can take the lock the other one waits for before that one has woken up, and both are in the circle again.
const repeatPause = 100 * time.Millisecond

// Repeat runs a transaction, and once more after a short pause if it ended in a deadlock: nothing of it was kept, and
// the other transaction goes on meanwhile, so that whoever asked notices nothing. Every deadlock is counted all the same
// (nacho_db_deadlocks_total): the order of locks (internal/lockorder) is meant to leave none.
//
// run may run twice. Whatever it fills outside of itself, it has to begin anew: a list it adds to, a number it counts
// up.
func Repeat(ctx context.Context, run func() error) error {
	err := run()
	if !IsDeadlock(err) {
		return err
	}
	select {
	case <-ctx.Done():
		return err
	case <-time.After(repeatPause):
	}
	slog.WarnContext(ctx, "a transaction ended in a deadlock and runs once more", "error", err)
	return run()
}
