package loadtest

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// person is a signed-in account of the test: its session cookie is all a browser has.
type person struct {
	name      string
	accountID uuid.UUID
	token     string
}

// seed signs in count accounts without the pages of the sign-in: it writes accounts and sessions of Nacho's own
// as api does after a sign-in with a password. The first is the owner of the run and new each time, because an
// account creates at most five spaces a day; the others are the same in every run (load-0001, load-0002, …), and
// the spaces of earlier runs are deleted and count for none of them. The sessions are new, Nacho's own: each use moves
// their end forward as for a browser (auth.Manager), and unseed ends them after the run; one never used ends after
// validFor.
func seed(ctx context.Context, pool *pgxpool.Pool, count, concurrency int, validFor time.Duration, run int64) ([]*person, error) {
	queries := dbgen.New(pool)
	people := make([]*person, count)
	group, ctx := errgroup.WithContext(ctx)
	group.SetLimit(concurrency)
	for i := range people {
		name := fmt.Sprintf("load-%04d", i)
		if i == 0 {
			name = fmt.Sprintf("load-owner-%d", run)
		}
		group.Go(func() error {
			p, err := seedOne(ctx, queries, name, validFor)
			people[i] = p
			return err
		})
	}
	return people, group.Wait()
}

func seedOne(ctx context.Context, queries *dbgen.Queries, name string, validFor time.Duration) (*person, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	accountID, err := queries.EnsureAccount(ctx, dbgen.EnsureAccountParams{
		ID:    id,
		Email: name + "@example.com",
		Name:  name,
	})
	if err != nil {
		return nil, fmt.Errorf("account %s: %w", name, err)
	}
	sessionID, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	token, hash := secret.NewToken()
	_, err = queries.CreateOwnSession(ctx, dbgen.CreateOwnSessionParams{
		ID:                sessionID,
		TokenHash:         hash,
		AccountID:         accountID,
		ExpiresAt:         time.Now().Add(validFor),
		KeycloakSessionID: "nacho:" + uuid.NewString(),
	})
	if err != nil {
		return nil, fmt.Errorf("session of %s: %w", name, err)
	}
	return &person{name: name, accountID: accountID, token: token}, nil
}

// unseed ends the sessions of the test; the accounts stay for the next run.
func unseed(ctx context.Context, pool *pgxpool.Pool, people []*person) error {
	queries := dbgen.New(pool)
	for _, p := range people {
		if p == nil {
			continue
		}
		if _, err := queries.DeleteSessionsOfAccount(ctx, p.accountID); err != nil {
			return fmt.Errorf("end sessions of %s: %w", p.name, err)
		}
	}
	return nil
}
