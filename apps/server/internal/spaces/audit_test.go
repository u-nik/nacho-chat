package spaces

import (
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
)

// The filter of the audit log takes every action the server records: one it refused would answer 400 to an
// owner who picks it in the client.
func TestTheFilterTakesEveryAction(t *testing.T) {
	for _, action := range audit.Actions {
		if len(action) > maxAuditActionLength || !auditActionCode.MatchString(action) {
			t.Errorf("the filter refuses the action %q", action)
		}
	}
}
