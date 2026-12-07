// Package events connects a role to NATS and is the one place that knows the subjects. Everything on NATS
// is an accelerator: nothing here is stored, and every receiver has another way to learn the same thing
// (docs/specification.md 5.8).
package events

import (
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"
)

// Connect returns a connection that keeps reconnecting for as long as the process runs. A role starts and
// stays ready without NATS; only live delivery pauses.
func Connect(url, name string, reg prometheus.Registerer) (*nats.Conn, error) {
	connected := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "nacho_nats_connected",
		Help: "1 while the connection to NATS is up.",
	})
	reg.MustRegister(connected)

	conn, err := nats.Connect(url,
		nats.Name(name),
		nats.RetryOnFailedConnect(true),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(2*time.Second),
		nats.ConnectHandler(func(*nats.Conn) {
			connected.Set(1)
			slog.Info("nats connected")
		}),
		nats.ReconnectHandler(func(*nats.Conn) {
			connected.Set(1)
			slog.Info("nats reconnected")
		}),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) {
			connected.Set(0)
			slog.Warn("nats disconnected", "error", err)
		}),
	)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

const (
	sessionPrefix      = "sess."
	sessionEndedSuffix = ".ended"

	// SessionEndedAll matches SessionEnded of every session.
	SessionEndedAll = sessionPrefix + "*" + sessionEndedSuffix
)

// SessionEnded is the subject on which api announces that a session is over. realtime closes the
// connections of that session.
func SessionEnded(sessionID uuid.UUID) string {
	return sessionPrefix + sessionID.String() + sessionEndedSuffix
}

// SessionOfEnded returns the session a subject of the form SessionEnded speaks about.
func SessionOfEnded(subject string) (uuid.UUID, bool) {
	if !strings.HasPrefix(subject, sessionPrefix) || !strings.HasSuffix(subject, sessionEndedSuffix) {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(subject[len(sessionPrefix) : len(subject)-len(sessionEndedSuffix)])
	return id, err == nil
}
