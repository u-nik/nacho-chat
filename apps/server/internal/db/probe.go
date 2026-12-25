package db

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
)

// tooManyConnections is the SQLSTATE of a server, database or login that has no connection left to give.
const tooManyConnections = "53300"

// Probe asks whether the database can be reached, on a connection of its own. The pool cannot answer that: while each
// of its connections is in use, a question waits in line and looks like a database that is gone, and a pod would leave
// the Service for being busy. The others would get its requests and follow (docs/specification.md 4.4).
type Probe struct {
	cfg *pgx.ConnConfig
	// turn lets one caller at a time use conn; a channel, so that waiting for it ends with the context.
	turn chan struct{}
	conn *pgx.Conn
}

// NewProbe opens nothing yet: the first Ping does.
func NewProbe(cfg config.Database, applicationName string) (*Probe, error) {
	connCfg, err := pgx.ParseConfig(DSN(cfg, applicationName))
	if err != nil {
		// The parse error of pgx can quote the connection string; only the target is safe to report.
		return nil, fmt.Errorf("database configuration for %s is invalid", cfg)
	}
	return &Probe{cfg: connCfg, turn: make(chan struct{}, 1)}, nil
}

// Ping answers within ctx whether the database can be reached. The connection stays open between two calls. One that
// has ended in the meantime, for example with a restart of PostgreSQL, is replaced at once.
func (p *Probe) Ping(ctx context.Context) error {
	select {
	case p.turn <- struct{}{}:
		defer func() { <-p.turn }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if p.conn != nil {
		if err := p.conn.Ping(ctx); err == nil {
			return nil
		}
		p.drop(ctx)
	}
	conn, err := pgx.ConnectConfig(ctx, p.cfg)
	if err != nil {
		var refused *pgconn.PgError
		if errors.As(err, &refused) && refused.Code == tooManyConnections {
			// The database answers, it is only full. A pod that left the Service now would give none of its connections
			// back, and its requests would go to the others.
			slog.WarnContext(ctx, "the database has no connection left for the readiness check", "error", err)
			return nil
		}
		return err
	}
	p.conn = conn
	return nil
}

// Close ends the connection, after a Ping that is still running.
func (p *Probe) Close(ctx context.Context) {
	p.turn <- struct{}{}
	defer func() { <-p.turn }()
	p.drop(ctx)
}

func (p *Probe) drop(ctx context.Context) {
	if p.conn == nil {
		return
	}
	// A connection that has broken off cannot say goodbye, which changes nothing about it being over.
	if err := p.conn.Close(ctx); err != nil {
		slog.DebugContext(ctx, "close the connection of the readiness check", "error", err)
	}
	p.conn = nil
}
