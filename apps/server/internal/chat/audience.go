package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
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

// maxGuestContacts bounds of how many members a guest hears the status in one space. Whoever shares
// conversations with more misses the status of the rest.
const maxGuestContacts = 20000

// Of returns what the connections of an account listen to: the account itself, every space it is an
// active member of, itself as a member there, and every conversation it belongs to. A guest listens to the
// guests of a space instead of the whole space. Next to that it says who the account is in each of those
// spaces, and whom it sees there as a guest.
func (a *Audience) Of(ctx context.Context, accountID uuid.UUID) (events.Audience, error) {
	var subjects []string
	var members []events.Member
	err := a.tenants.AsAccount(ctx, accountID, func(work *tenant.Account) error {
		subjects, members = []string{events.ToAccount(accountID)}, nil
		guestIn := map[uuid.UUID]bool{}
		memberships, err := work.Queries.ListOwnMemberships(ctx, maxAudienceSpaces)
		if err != nil {
			return fmt.Errorf("list memberships of account: %w", err)
		}
		for _, membership := range memberships {
			if membership.Suspended {
				// Nobody works there, so the account is nobody there. An owner still hears that the space changed: that
				// it is back, or deleted (docs/specification.md 3.37). The list of conversations below leaves it out.
				if authz.Role(membership.Role) == authz.RoleOwner {
					subjects = append(subjects, events.ToSpace(membership.SpaceID))
				}
				continue
			}
			guest := !authz.JoinsDefaultChannels(authz.Role(membership.Role))
			guestIn[membership.SpaceID] = guest
			members = append(members, events.Member{SpaceID: membership.SpaceID, ID: membership.ID, Name: membership.Name, Away: membership.Away, Guest: guest,
				Quiet: events.Quiet{Rules: membership.Quiet, TimeZone: membership.TimeZone, Version: membership.AccountVersion}})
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
				// What goes to a whole space is for who is known not to be a guest there. A space beyond the
				// memberships that were read has no role here: its connection hears nothing meant for everybody.
				if guest, known := guestIn[space]; known && guest {
					subjects = append(subjects, events.ToGuests(space))
				} else if known {
					subjects = append(subjects, events.ToSpace(space))
				}
				subjects = append(subjects, events.ToMember(space, row.MemberID))
			}
			if row.ConversationID != nil {
				subjects = append(subjects, events.ToConversation(space, *row.ConversationID))
			}
		}
		return nil
	})
	if err != nil {
		return events.Audience{}, err
	}
	for i, member := range members {
		if !member.Guest {
			continue
		}
		// Whom a guest sees is a question inside the space, asked as the guest.
		var contacts []uuid.UUID
		err := a.tenants.InSpace(ctx, tenant.Person(accountID), member.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
			var err error
			contacts, err = scope.Queries.ListContactsOfGuest(ctx, dbgen.ListContactsOfGuestParams{
				SpaceID: member.SpaceID, GuestID: member.ID, MaxRows: maxGuestContacts,
			})
			if err != nil {
				return fmt.Errorf("list contacts of guest: %w", err)
			}
			if len(contacts) == maxGuestContacts {
				slog.WarnContext(ctx, "guest sees more members than a connection hears the status of", "spaceId", member.SpaceID)
			}
			return nil
		})
		var refusal *apierror.Error
		if errors.As(err, &refusal) && refusal.Code == apierror.CodeNotFound {
			// Gone from the space since the list above: the connection hears it with the next change.
			continue
		}
		if err != nil {
			return events.Audience{}, err
		}
		members[i].Contacts = contacts
	}
	return events.Audience{Subjects: subjects, Members: members}, nil
}

// QuietOf returns by which rules the notifications of members of a space are paused, as somebody of the space asks it;
// whoever has no account, such as a bot, is missing.
func (a *Audience) QuietOf(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, memberIDs []uuid.UUID) (map[uuid.UUID]events.Quiet, error) {
	var found map[uuid.UUID]events.Quiet
	err := a.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		rows, err := scope.Queries.ListQuietRulesOfMembers(ctx, dbgen.ListQuietRulesOfMembersParams{SpaceID: spaceID, MemberIds: memberIDs})
		if err != nil {
			return fmt.Errorf("list quiet times of members: %w", err)
		}
		found = make(map[uuid.UUID]events.Quiet, len(rows))
		for _, row := range rows {
			found[row.ID] = events.Quiet{Rules: row.Quiet, TimeZone: row.TimeZone, Version: row.AccountVersion}
		}
		return nil
	})
	return found, err
}

// OfBot returns what the connections of a bot listen to: its space, itself as a member there and every
// conversation it belongs to, as long as it is an active member of a space that is in use. A bot that
// is gone listens to nothing; the end of its tokens closes its connections (docs/specification.md 5.8).
func (a *Audience) OfBot(ctx context.Context, spaceID, memberID uuid.UUID) (events.Audience, error) {
	var audience events.Audience
	err := a.tenants.InSpace(ctx, tenant.Bot(memberID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		member, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: spaceID, ID: memberID})
		if err != nil {
			return fmt.Errorf("load bot: %w", err)
		}
		conversations, err := scope.Queries.ListConversationIDsOfMember(ctx, dbgen.ListConversationIDsOfMemberParams{
			SpaceID: spaceID, MemberID: memberID, MaxRows: maxAudienceRows,
		})
		if err != nil {
			return fmt.Errorf("list conversations of bot: %w", err)
		}
		if len(conversations) == maxAudienceRows {
			slog.WarnContext(ctx, "bot is in more conversations than a connection listens to", "memberId", memberID)
		}
		subjects := []string{events.ToSpace(spaceID), events.ToMember(spaceID, memberID)}
		for _, conversation := range conversations {
			subjects = append(subjects, events.ToConversation(spaceID, conversation))
		}
		audience = events.Audience{
			Subjects: subjects,
			Members:  []events.Member{{SpaceID: spaceID, ID: memberID, Name: member.Name}},
		}
		return nil
	})
	var apiErr *apierror.Error
	if errors.As(err, &apiErr) && apiErr.Code == apierror.CodeNotFound {
		return events.Audience{}, nil
	}
	return audience, err
}
