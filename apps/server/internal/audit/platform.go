package audit

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
)

// What platform admins do is recorded in a log of its own (docs/specification.md 3.37), which belongs to no space: it
// tells who did what to which space or account. The spaces do not learn who it was; what changes one is in its own log
// as well, under ByOperator.
const (
	PlatformSpaceViewed      = "space.viewed"
	PlatformSpaceSuspended   = "space.suspended"
	PlatformSpaceUnsuspended = "space.unsuspended"
	PlatformSpaceDeleted     = "space.deleted"
	PlatformAccountLookedUp  = "account.looked_up"
)

// TargetAccount is the kind of object an entry about an account points at; no entry of a space does.
const TargetAccount = "account"

// ByOperator is what an entry in the log of a space holds when a platform admin acted: it names no actor.
var ByOperator = map[string]any{"byOperator": true}

// PlatformEvent is an entry of the log of the platform admins.
type PlatformEvent struct {
	Action string
	// Actor is the account of the platform admin.
	Actor      uuid.UUID
	TargetType string
	// Target is uuid.Nil where nothing was found.
	Target uuid.UUID
	// Data holds what the target alone does not say, without names and addresses.
	Data map[string]any
}

// RecordPlatform writes event in the transaction of queries, which is the one of what it describes: there is either both
// or neither. The application cannot read the log, nor change an entry.
func RecordPlatform(ctx context.Context, queries *dbgen.Queries, event PlatformEvent) error {
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	data := []byte("{}")
	if len(event.Data) > 0 {
		if data, err = json.Marshal(event.Data); err != nil {
			return fmt.Errorf("encode platform audit event: %w", err)
		}
	}
	params := dbgen.InsertPlatformAuditEventParams{
		ID: id, ActorID: event.Actor, Action: event.Action, TargetType: event.TargetType, Data: data,
	}
	if event.Target != uuid.Nil {
		params.TargetID = &event.Target
	}
	if err := queries.InsertPlatformAuditEvent(ctx, params); err != nil {
		return fmt.Errorf("record platform audit event %s: %w", event.Action, err)
	}
	return nil
}
