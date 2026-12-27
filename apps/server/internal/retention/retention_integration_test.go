//go:build integration

package retention_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/retention"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
)

// The database says which messages are due, and this package what people are told: both read the same rows and have to
// come to the same period, for every kind of conversation and whatever waits, has passed or was never set.
func TestTheDatabaseAndThePackageAgreeOnThePeriodInEffect(t *testing.T) {
	t.Parallel()
	database := testenv.Database(t)
	owner := database.Owner(t)
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := owner.Exec(context.Background(), statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	// What a space or a channel may have set: the last period, the one before it, and when it applies.
	states := []string{"null, null, null", "30, null, null"}
	for _, from := range []string{"now() + interval '1 hour'", "now() - interval '1 hour'"} {
		states = append(states, "30, null, "+from, "30, 90, "+from)
	}
	for i, channels := range states {
		space := uuid.New()
		exec(fmt.Sprintf(`insert into spaces (id, slug, name, channel_retention_days, channel_retention_before_days, channel_retention_from,
			direct_retention_days, direct_retention_before_days, direct_retention_from) values ($1, $2, $2, %s, %s)`, channels, states[len(states)-1-i]),
			space, fmt.Sprintf("space-%d", i))
		exec("insert into conversations (space_id, id, kind, dm_key) values ($1, $2, 'dm', 'one')", space, uuid.New())
		for j, own := range states {
			exec(fmt.Sprintf(`insert into conversations (space_id, id, kind, name, retention_own, retention_days, retention_before_days, retention_from)
				values ($1, $2, 'public', $3, true, %s)`, own), space, uuid.New(), fmt.Sprintf("own-%d", j))
		}
		for j, returned := range []string{"null, null", "90, now() + interval '1 hour'", "null, now() + interval '1 hour'", "90, now() - interval '1 hour'"} {
			exec(fmt.Sprintf(`insert into conversations (space_id, id, kind, name, retention_before_days, retention_from)
				values ($1, $2, 'private', $3, %s)`, returned), space, uuid.New(), fmt.Sprintf("returned-%d", j))
		}
	}

	var moment time.Time
	if err := owner.QueryRow(t.Context(), "select now()").Scan(&moment); err != nil {
		t.Fatal(err)
	}
	queries := dbgen.New(owner)
	rows, err := owner.Query(t.Context(), "select space_id, conversation_id, days from conversation_periods")
	if err != nil {
		t.Fatal(err)
	}
	type period struct {
		SpaceID, ConversationID uuid.UUID
		Days                    *int32
	}
	periods, err := pgx.CollectRows(rows, pgx.RowToStructByPos[period])
	if err != nil {
		t.Fatal(err)
	}
	if want := len(states) * (1 + len(states) + 4); len(periods) != want {
		t.Fatalf("%d conversations have a period, want %d", len(periods), want)
	}
	for _, found := range periods {
		space, err := queries.GetSpace(t.Context(), found.SpaceID)
		if err != nil {
			t.Fatal(err)
		}
		conversation, err := queries.GetConversation(t.Context(), dbgen.GetConversationParams{SpaceID: found.SpaceID, ID: found.ConversationID})
		if err != nil {
			t.Fatal(err)
		}
		followed := retention.ChannelsOf(space)
		if conversation.Kind == "dm" {
			followed = retention.DirectMessagesOf(space)
		}
		want := retention.ExceptionOf(conversation).InEffect(followed, moment)
		if fmt.Sprint(deref(found.Days)) != fmt.Sprint(deref(want)) {
			t.Errorf("%s in %s: the database says %v, the package %v", conversation.Kind, space.Slug, deref(found.Days), deref(want))
		}
	}
}

func deref(days *int32) any {
	if days == nil {
		return "forever"
	}
	return *days
}
