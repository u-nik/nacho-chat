package realtime

import (
	"context"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// realtime names what is missing of what it needs. The limit on connections is its one option.
func TestRealtimeIsNotPutTogetherWithoutWhatItNeeds(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://nacho_app@127.0.0.1:1/nacho")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	required := func() Dependencies {
		return Dependencies{
			Pool: pool, Bus: &nats.Conn{}, PresenceReplicas: 1, Public: urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}),
			Metrics: prometheus.NewRegistry(),
		}
	}
	if _, err := New(required()); err != nil {
		t.Fatalf("realtime with everything required and no option: %v", err)
	}
	fields := reflect.TypeFor[Dependencies]()
	for i := range fields.NumField() {
		name := fields.Field(i).Name
		if name == "MaxConnections" {
			continue
		}
		deps := required()
		reflect.ValueOf(&deps).Elem().Field(i).SetZero()
		if _, err := New(deps); err == nil || !strings.HasSuffix(err.Error(), "without "+name) {
			t.Errorf("realtime without %s: %v", name, err)
		}
	}
}
