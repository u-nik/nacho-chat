package chat

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// maxAudienceRows bounds what one connection listens to. Nobody comes close; whoever does keeps the
// connection and misses live events of the conversations beyond it.
const maxAudienceRows = 20000

// Audience knows which events an account is meant to hear. realtime asks it when a browser connects and
// whenever the account is told that its spaces or conversations have changed.
type Audience struct {
	tenants *tenant.Tenants
}

func NewAudience(tenants *tenant.Tenants) *Audience {
	return &Audience{tenants: tenants}
}

// maxAudienceSpaces bounds in how many spaces a connection stands for its account. The limit of spaces
// per account keeps the number far below it.
const maxAudienceSpaces = 1000

// Of returns what the connections of an account listen to: the account itself, every space it is an
// active member of, itself as a member there, and every conversation it belongs to. Next to that it says
// who the account is in each of those spaces.
func (a *Audience) Of(ctx context.Context, accountID uuid.UUID) (events.Audience, error) {
	subjects := []string{events.ToAccount(accountID)}
	var members []events.Member
	err := a.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		memberships, err := work.Queries.ListOwnMemberships(ctx, maxAudienceSpaces)
		if err != nil {
			return fmt.Errorf("list memberships of account: %w", err)
		}
		for _, membership := range memberships {
			members = append(members, events.Member{SpaceID: membership.SpaceID, ID: membership.ID, Name: membership.Name, Away: membership.Away})
		}
		rows, err := work.Queries.ListOwnConversations(ctx, maxAudienceRows)
		if err != nil {
			return fmt.Errorf("list conversations of account: %w", err)
		}
		if len(rows) == maxAudienceRows {
			slog.WarnContext(ctx, "account is in more conversations than a connection listens to", "accountId", accountID)
		}
		var space uuid.UUID
		for _, row := range rows {
			// The rows of a space follow one another.
			if row.SpaceID != space {
				space = row.SpaceID
				subjects = append(subjects, events.ToSpace(space), events.ToMember(space, row.MemberID))
			}
			if row.ConversationID != nil {
				subjects = append(subjects, events.ToConversation(space, *row.ConversationID))
			}
		}
		return nil
	})
	return events.Audience{Subjects: subjects, Members: members}, err
}
