package spaces

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/pictures"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

const (
	kindEmail = "email"
	kindLink  = "link"

	defaultLinkDays = 7
	maxLinkDays     = 30
	maxLinkUses     = 1000

	// purposeInvitationToken seals the token of an invitation on its way through the job queue.
	purposeInvitationToken = "invitation-token"
)

// invitationView shows an invitation. channels are the channels it puts a guest into that the reader sees,
// count how many there are in all: a private channel the reader does not belong to is only counted.
func invitationView(invitation dbgen.Invitation, channels []uuid.UUID, count int) openapi.Invitation {
	view := openapi.Invitation{
		Id:           invitation.ID,
		Kind:         openapi.InvitationKind(invitation.Kind),
		Email:        invitation.Email,
		Role:         openapi.InvitedRole(invitation.Role),
		ChannelIds:   channels,
		ChannelCount: count,
		GuestUntil:   invitation.GuestUntil,
		CreatedBy:    invitation.CreatedBy,
		CreatedAt:    invitation.CreatedAt,
		ExpiresAt:    invitation.ExpiresAt,
		Uses:         int(invitation.Uses),
	}
	if view.ChannelIds == nil {
		view.ChannelIds = []uuid.UUID{}
	}
	if invitation.MaxUses != nil {
		maxUses := int(*invitation.MaxUses)
		view.MaxUses = &maxUses
	}
	return view
}

// invitationViews shows invitations to the member reader with the channels they put a guest into, as far as
// those still exist and the reader sees them; the others are counted (invitationView).
func invitationViews(ctx context.Context, queries *dbgen.Queries, spaceID, reader uuid.UUID, invitations ...dbgen.Invitation) ([]openapi.Invitation, error) {
	views := make([]openapi.Invitation, 0, len(invitations))
	var guests []uuid.UUID
	for _, invitation := range invitations {
		if invitation.Role == string(authz.RoleGuest) {
			guests = append(guests, invitation.ID)
		}
	}
	channels := map[uuid.UUID][]uuid.UUID{}
	counts := map[uuid.UUID]int{}
	if len(guests) > 0 {
		rows, err := queries.ListInvitationChannels(ctx, dbgen.ListInvitationChannelsParams{SpaceID: spaceID, InvitationIds: guests, MemberID: reader})
		if err != nil {
			return nil, fmt.Errorf("list channels of invitations: %w", err)
		}
		for _, row := range rows {
			counts[row.InvitationID]++
			if row.Visible {
				channels[row.InvitationID] = append(channels[row.InvitationID], row.ConversationID)
			}
		}
	}
	for _, invitation := range invitations {
		views = append(views, invitationView(invitation, channels[invitation.ID], counts[invitation.ID]))
	}
	return views, nil
}

// oneInvitationView is invitationViews for a single invitation.
func oneInvitationView(ctx context.Context, queries *dbgen.Queries, reader uuid.UUID, invitation dbgen.Invitation) (openapi.Invitation, error) {
	views, err := invitationViews(ctx, queries, invitation.SpaceID, reader, invitation)
	if err != nil {
		return openapi.Invitation{}, err
	}
	return views[0], nil
}

// open reports whether somebody can still join through the invitation.
func (s *Service) open(invitation dbgen.Invitation, space dbgen.Space) bool {
	switch {
	case invitation.RevokedAt != nil, !invitation.ExpiresAt.After(s.now()):
		return false
	case invitation.MaxUses != nil && invitation.Uses >= *invitation.MaxUses:
		return false
	case invitation.GuestUntil != nil && !invitation.GuestUntil.After(s.now()):
		// Whoever joined as a guest now would be one past their end date.
		return false
	case space.DeletedAt != nil:
		return false
	case invitation.Kind == kindLink && !space.InvitationLinksEnabled:
		return false
	default:
		return true
	}
}

type invitationCursor struct {
	CreatedAt time.Time `json:"c"`
	ID        uuid.UUID `json:"i"`
}

// The list runs from the newest invitation down, so it starts above every entry there can be.
var firstInvitation = invitationCursor{CreatedAt: time.Date(9999, 12, 31, 0, 0, 0, 0, time.UTC), ID: uuid.Max}

// ListInvitations returns a page of the invitations of a space that are neither used up, revoked nor run
// out. Links stay in the list while the space has links switched off: they count again once it switches
// them back on, and whoever manages invitations has to see and be able to revoke them until then.
func (s *Service) ListInvitations(ctx context.Context, actor Actor, spaceID uuid.UUID, cursor *string, limit *int) (openapi.InvitationList, error) {
	var list openapi.InvitationList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	position := firstInvitation
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.InvitationList{Items: []openapi.Invitation{}}
		if !scope.Member.Can(authz.InviteMembers) {
			return apierror.Forbidden()
		}
		rows, err := scope.Queries.ListOpenInvitations(ctx, dbgen.ListOpenInvitationsParams{
			SpaceID:         spaceID,
			BeforeCreatedAt: position.CreatedAt,
			BeforeID:        position.ID,
			MaxRows:         int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list invitations: %w", err)
		}
		rows, more := page.Next(rows, size)
		if list.Items, err = invitationViews(ctx, scope.Queries, spaceID, scope.Member.ID, rows...); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(invitationCursor{CreatedAt: last.CreatedAt, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// reserveInvitation counts one more invitation against the limit of the space. The caller holds the lock
// on the space (Scope.Lock), so that requests arriving together are counted one after the other; the audit
// entry the caller writes afterwards is what the next one counts.
func (s *Service) reserveInvitation(ctx context.Context, scope *tenant.Scope) error {
	count, err := scope.Queries.CountAuditEventsSince(ctx, dbgen.CountAuditEventsSinceParams{
		SpaceID: scope.Space.ID,
		Actions: []string{audit.InvitationCreated, audit.InvitationRenewed},
		Since:   s.now().Add(-day),
	})
	if err != nil {
		return fmt.Errorf("count invitations: %w", err)
	}
	if count >= MaxInvitationsPerSpaceAndDay {
		return apierror.LimitReached("a space can send at most 200 invitations a day")
	}
	return nil
}

// inviterName is the name the acting member goes by, as invited people get to read it.
func inviterName(ctx context.Context, scope *tenant.Scope) (string, error) {
	row, err := scope.Queries.GetMember(ctx, dbgen.GetMemberParams{SpaceID: scope.Space.ID, ID: scope.Member.ID})
	if err != nil {
		return "", fmt.Errorf("load inviting member: %w", err)
	}
	return memberName(row.DisplayName, row.AccountName), nil
}

// queueInvitationEmail hands the e-mail of an invitation to worker, in the transaction that wrote the
// invitation. The token travels sealed: the database, which also holds the queue, never sees it.
func (s *Service) queueInvitationEmail(ctx context.Context, scope *tenant.Scope, invitationID uuid.UUID, token string, actor Actor) error {
	language, err := languageOf(ctx, scope.Queries, actor)
	if err != nil {
		return err
	}
	_, err = s.jobs.InsertTx(ctx, scope.Tx, InvitationEmailArgs{
		SpaceID:      scope.Space.ID,
		InvitationID: invitationID,
		Token:        s.box.Seal(purposeInvitationToken, []byte(token)),
		Language:     language,
	}, nil)
	if err != nil {
		return fmt.Errorf("queue invitation e-mail: %w", err)
	}
	return nil
}

func recordInvitation(ctx context.Context, scope *tenant.Scope, action string, invitation dbgen.Invitation, channels int) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     action,
		Actor:      scope.Member.ID,
		TargetType: audit.TargetInvitation,
		Target:     invitation.ID,
		Data:       invitationRecord(invitation, channels),
	})
}

// invitationRecord is what the audit log keeps of an invitation: how it reaches whoever is invited and, for a
// guest, that it makes one and into how many channels. Which channels they are is on record once the guest
// joins them (join): until then the invitation can change, and a list of IDs would show private channels to
// whoever reads the log without belonging to them.
func invitationRecord(invitation dbgen.Invitation, channels int) map[string]any {
	data := map[string]any{"kind": invitation.Kind}
	if invitation.Role == string(authz.RoleGuest) {
		data["role"] = invitation.Role
		data["channels"] = channels
	}
	return data
}

// CreateInvitation invites one address by e-mail or creates a link that many can use. An invitation by
// e-mail can make a guest of whoever accepts it, with the channels the guest joins and an optional end date
// (docs/specification.md 3.3).
func (s *Service) CreateInvitation(ctx context.Context, actor Actor, spaceID uuid.UUID, body openapi.InvitationCreate) (openapi.Invitation, error) {
	fields := &validate.Fields{}
	var email string
	days := defaultLinkDays
	var maxUses *int32
	role := openapi.InvitedRoleMember
	if body.Role != nil {
		role = *body.Role
	}
	guest := role == openapi.InvitedRoleGuest
	var channelIDs []uuid.UUID
	switch {
	case !role.Valid():
		fields.Add("role", apierror.FieldInvalid)
	case guest && body.Kind == openapi.Link:
		// A link reaches whoever has it; a guest is somebody in particular.
		fields.Add("role", apierror.FieldNotAllowed)
	case guest:
		channelIDs = guestChannelIDs(fields, body.ChannelIds)
		if body.GuestUntil != nil && !body.GuestUntil.After(s.now()) {
			fields.Add("guestUntil", apierror.FieldInvalid)
		}
	default:
		if body.ChannelIds != nil {
			fields.Add("channelIds", apierror.FieldNotAllowed)
		}
		if body.GuestUntil != nil {
			fields.Add("guestUntil", apierror.FieldNotAllowed)
		}
	}
	switch body.Kind {
	case openapi.Email:
		if body.Email == nil {
			fields.Add("email", apierror.FieldRequired)
		} else {
			email = fields.Email("email", *body.Email)
		}
		if body.ExpiresInDays != nil {
			fields.Add("expiresInDays", apierror.FieldNotAllowed)
		}
		if body.MaxUses != nil {
			fields.Add("maxUses", apierror.FieldNotAllowed)
		}
	case openapi.Link:
		if body.Email != nil {
			fields.Add("email", apierror.FieldNotAllowed)
		}
		if body.ExpiresInDays != nil {
			if days = *body.ExpiresInDays; days < 1 || days > maxLinkDays {
				fields.Add("expiresInDays", apierror.FieldInvalid)
			}
		}
		if body.MaxUses != nil {
			if *body.MaxUses < 1 || *body.MaxUses > maxLinkUses {
				fields.Add("maxUses", apierror.FieldInvalid)
			} else {
				value := int32(*body.MaxUses)
				maxUses = &value
			}
		}
	default:
		fields.Add("kind", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.Invitation{}, err
	}
	invitationID, err := uuid.NewV7()
	if err != nil {
		return openapi.Invitation{}, err
	}
	token, hash := secret.NewToken()

	var view openapi.Invitation
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// Rights and settings are checked after the lock: they are as of now, not as of before the wait.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.CanInvite(guest) {
			return apierror.Forbidden()
		}
		if body.Kind == openapi.Link && !scope.Space.InvitationLinksEnabled {
			return apierror.Forbidden()
		}
		if err := checkGuestChannels(ctx, scope, channelIDs); err != nil {
			return err
		}
		if err := s.reserveInvitation(ctx, scope); err != nil {
			return err
		}
		name, err := inviterName(ctx, scope)
		if err != nil {
			return err
		}

		if body.Kind == openapi.Link {
			invitation, err := scope.Queries.CreateLinkInvitation(ctx, dbgen.CreateLinkInvitationParams{
				SpaceID:       spaceID,
				ID:            invitationID,
				TokenHash:     hash,
				CreatedBy:     scope.Member.ID,
				InvitedByName: name,
				ExpiresAt:     s.now().Add(time.Duration(days) * day),
				MaxUses:       maxUses,
			})
			if err != nil {
				return fmt.Errorf("create invitation link: %w", err)
			}
			if err := recordInvitation(ctx, scope, audit.InvitationCreated, invitation, 0); err != nil {
				return err
			}
			if err := invitationsChanged(ctx, scope.Queries, scope.Outbox, scope.Space, nil); err != nil {
				return err
			}
			view = invitationView(invitation, nil, 0)
			link := s.public.Invitation(token)
			view.Url = &link
			return nil
		}

		// An open invitation to the same address is renewed instead of joined by a second one: the old link
		// stops working and the new one goes out, with what this one gives. Whoever sent it, that takes what sending one
		// again does (ResendInvitation).
		if !scope.Member.Can(authz.InviteMembers) {
			open, err := scope.Queries.HasOpenInvitationTo(ctx, dbgen.HasOpenInvitationToParams{SpaceID: spaceID, Email: email})
			if err != nil {
				return fmt.Errorf("look for open invitation to address: %w", err)
			}
			if open {
				return apierror.Forbidden()
			}
		}
		invitation, err := scope.Queries.UpsertEmailInvitation(ctx, dbgen.UpsertEmailInvitationParams{
			SpaceID:       spaceID,
			ID:            invitationID,
			Email:         &email,
			TokenHash:     hash,
			CreatedBy:     scope.Member.ID,
			InvitedByName: name,
			ExpiresAt:     s.now().Add(EmailInvitationDays * day),
			Role:          string(role),
			GuestUntil:    body.GuestUntil,
		})
		if err != nil {
			return fmt.Errorf("create invitation: %w", err)
		}
		err = scope.Queries.ClearInvitationChannels(ctx, dbgen.ClearInvitationChannelsParams{SpaceID: spaceID, InvitationID: invitation.ID})
		if err != nil {
			return fmt.Errorf("clear channels of invitation: %w", err)
		}
		if len(channelIDs) > 0 {
			err = scope.Queries.AddInvitationChannels(ctx, dbgen.AddInvitationChannelsParams{SpaceID: spaceID, InvitationID: invitation.ID, ConversationIds: channelIDs})
			if err != nil {
				return fmt.Errorf("add channels of invitation: %w", err)
			}
		}
		action := audit.InvitationCreated
		if invitation.ID != invitationID {
			action = audit.InvitationRenewed
		}
		if err := recordInvitation(ctx, scope, action, invitation, len(channelIDs)); err != nil {
			return err
		}
		if err := s.queueInvitationEmail(ctx, scope, invitation.ID, token, actor); err != nil {
			return err
		}
		if err := invitationsChanged(ctx, scope.Queries, scope.Outbox, scope.Space, invitation.Email); err != nil {
			return err
		}
		view = invitationView(invitation, channelIDs, len(channelIDs))
		return nil
	})
	return view, err
}

// guestChannelIDs checks the form of the channels a guest invitation names: at least one, at most
// MaxGuestChannels, each once.
func guestChannelIDs(fields *validate.Fields, ids *[]uuid.UUID) []uuid.UUID {
	if ids == nil || len(*ids) == 0 {
		fields.Add("channelIds", apierror.FieldRequired)
		return nil
	}
	if len(*ids) > MaxGuestChannels {
		fields.Add("channelIds", apierror.FieldTooLong)
		return nil
	}
	seen := make(map[uuid.UUID]bool, len(*ids))
	for _, id := range *ids {
		if seen[id] {
			fields.Add("channelIds", apierror.FieldInvalid)
			return nil
		}
		seen[id] = true
	}
	return *ids
}

// checkGuestChannels checks that the inviting member may put a guest into each of the channels: one they
// see, not archived and not the main channel, which has no guests. A channel they do not see is invalid like
// one that does not exist, so that the answer tells nothing about it.
func checkGuestChannels(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	rows, err := scope.Queries.ListChannelsForInvitation(ctx, dbgen.ListChannelsForInvitationParams{SpaceID: scope.Space.ID, Ids: ids, MemberID: scope.Member.ID})
	if err != nil {
		return fmt.Errorf("load channels of invitation: %w", err)
	}
	fields := &validate.Fields{}
	usable := 0
	for _, row := range rows {
		switch {
		case !chat.SeesConversation(scope.Member, row.Kind, row.Member):
		case row.IsMain:
			fields.Add("channelIds", apierror.FieldNotAllowed)
			return fields.Err()
		case row.ArchivedAt == nil:
			usable++
		}
	}
	if usable != len(ids) {
		fields.Add("channelIds", apierror.FieldInvalid)
	}
	return fields.Err()
}

func openInvitation(ctx context.Context, scope *tenant.Scope, invitationID uuid.UUID) (dbgen.Invitation, error) {
	invitation, err := scope.Queries.GetOpenInvitation(ctx, dbgen.GetOpenInvitationParams{SpaceID: scope.Space.ID, ID: invitationID})
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.Invitation{}, apierror.NotFound()
	}
	if err != nil {
		return dbgen.Invitation{}, fmt.Errorf("load invitation: %w", err)
	}
	return invitation, nil
}

// GetInvitation returns one open invitation of a space.
func (s *Service) GetInvitation(ctx context.Context, actor Actor, spaceID, invitationID uuid.UUID) (openapi.Invitation, error) {
	var view openapi.Invitation
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if !scope.Member.Can(authz.InviteMembers) {
			return apierror.Forbidden()
		}
		invitation, err := openInvitation(ctx, scope, invitationID)
		if err != nil {
			return err
		}
		view, err = oneInvitationView(ctx, scope.Queries, scope.Member.ID, invitation)
		return err
	})
	return view, err
}

// RevokeInvitation ends an open invitation; its link stops working at once.
func (s *Service) RevokeInvitation(ctx context.Context, actor Actor, spaceID, invitationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.InviteMembers) {
			return apierror.Forbidden()
		}
		email, err := scope.Queries.RevokeInvitation(ctx, dbgen.RevokeInvitationParams{SpaceID: spaceID, ID: invitationID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("revoke invitation: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, spaceID, audit.Event{
			Action:     audit.InvitationRevoked,
			Actor:      scope.Member.ID,
			TargetType: audit.TargetInvitation,
			Target:     invitationID,
		})
		if err != nil {
			return err
		}
		return invitationsChanged(ctx, scope.Queries, scope.Outbox, scope.Space, email)
	})
}

// openInvitationsOf counts, for whoever may revoke invitations and remove the member, who has the role held, the open
// invitations the member created: what RemoveMember withdraws if asked to. For anybody else it is nil.
func openInvitationsOf(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID, held authz.Held) (*int, error) {
	if !scope.Member.Can(authz.InviteMembers) || !scope.Member.CanRemove(memberID, held) {
		return nil, nil
	}
	count, err := scope.Queries.CountOpenInvitationsOf(ctx, dbgen.CountOpenInvitationsOfParams{SpaceID: scope.Space.ID, CreatedBy: memberID})
	if err != nil {
		return nil, fmt.Errorf("count open invitations of member: %w", err)
	}
	open := int(count)
	return &open, nil
}

// revokeInvitationsOf ends every open invitation the member created, each on record as if it were revoked
// alone. The caller holds the lock of the space and has checked the right to revoke invitations.
func revokeInvitationsOf(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) error {
	revoked, err := scope.Queries.RevokeInvitationsOf(ctx, dbgen.RevokeInvitationsOfParams{SpaceID: scope.Space.ID, CreatedBy: memberID})
	if err != nil {
		return fmt.Errorf("revoke invitations of member: %w", err)
	}
	if len(revoked) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(revoked))
	emails := make([]*string, len(revoked))
	for i, invitation := range revoked {
		ids[i], emails[i] = invitation.ID, invitation.Email
	}
	err = audit.RecordEach(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action:     audit.InvitationRevoked,
		Actor:      scope.Member.ID,
		TargetType: audit.TargetInvitation,
	}, ids)
	if err != nil {
		return err
	}
	return invitationsChanged(ctx, scope.Queries, scope.Outbox, scope.Space, emails...)
}

// ResendInvitation gives an e-mail invitation a new link and a new deadline and sends it again.
func (s *Service) ResendInvitation(ctx context.Context, actor Actor, spaceID, invitationID uuid.UUID) (openapi.Invitation, error) {
	token, hash := secret.NewToken()
	var view openapi.Invitation
	err := s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if !scope.Member.Can(authz.InviteMembers) {
			return apierror.Forbidden()
		}
		current, err := openInvitation(ctx, scope, invitationID)
		if err != nil {
			return err
		}
		if current.Kind != kindEmail {
			return apierror.InvalidRequest("only an invitation by e-mail can be sent again")
		}
		// Whoever may not invite guests does not renew an invitation as one either.
		if !scope.Member.CanInvite(authz.Role(current.Role) == authz.RoleGuest) {
			return apierror.Forbidden()
		}
		if err := s.reserveInvitation(ctx, scope); err != nil {
			return err
		}
		name, err := inviterName(ctx, scope)
		if err != nil {
			return err
		}
		invitation, err := scope.Queries.RenewEmailInvitation(ctx, dbgen.RenewEmailInvitationParams{
			SpaceID:       spaceID,
			ID:            invitationID,
			TokenHash:     hash,
			ExpiresAt:     s.now().Add(EmailInvitationDays * day),
			CreatedBy:     scope.Member.ID,
			InvitedByName: name,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			// Run out between the read above and here.
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("renew invitation: %w", err)
		}
		if view, err = oneInvitationView(ctx, scope.Queries, scope.Member.ID, invitation); err != nil {
			return err
		}
		if err := recordInvitation(ctx, scope, audit.InvitationRenewed, invitation, view.ChannelCount); err != nil {
			return err
		}
		if err := s.queueInvitationEmail(ctx, scope, invitation.ID, token, actor); err != nil {
			return err
		}
		return invitationsChanged(ctx, scope.Queries, scope.Outbox, scope.Space, invitation.Email)
	})
	return view, err
}

// presentedInvitation is what the token of an invitation leads to, and who presents it.
type presentedInvitation struct {
	account    dbgen.GetAccountRow
	invitation dbgen.Invitation
	space      dbgen.Space
}

// invitationBehind returns the invitation with this token and the space it leads to, for the account that
// follows the link. The transaction has presented the token (tenant.PresentInvitationToken); without that
// the schema shows neither.
func invitationBehind(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID, tokenHash []byte) (presentedInvitation, error) {
	var none presentedInvitation
	account, err := queries.GetAccount(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, apierror.Unauthenticated()
	}
	if err != nil {
		return none, fmt.Errorf("load account: %w", err)
	}
	invitation, err := queries.GetInvitationByTokenHash(ctx, tokenHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, apierror.NotFound()
	}
	if err != nil {
		return none, fmt.Errorf("load invitation: %w", err)
	}
	space, err := queries.GetSpace(ctx, invitation.SpaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		// The schema shows the space of an invitation only while somebody can accept it.
		return none, apierror.InvitationGone()
	}
	if err != nil {
		return none, fmt.Errorf("load space of invitation: %w", err)
	}
	return presentedInvitation{account: account, invitation: invitation, space: space}, nil
}

// predatesEnd refuses an account whose membership ended after the invitation was made: whoever was removed or
// left comes back only through one from after that (docs/specification.md 3.4).
func predatesEnd(ctx context.Context, queries *dbgen.Queries, spaceID, invitationID, accountID uuid.UUID) error {
	ended, err := queries.EndedSinceInvitation(ctx, dbgen.EndedSinceInvitationParams{SpaceID: spaceID, ID: invitationID, AccountID: &accountID})
	if err != nil {
		return fmt.Errorf("compare invitation with the end of the membership: %w", err)
	}
	if ended {
		return apierror.MembershipEnded()
	}
	return nil
}

// refusal says why the invitation is not open to the account that presents it, or nil if it is
// (docs/specification.md 3.4): a link is open to everybody who is signed in, an invitation by e-mail only to
// the account with the invited address, both only until they run out, are revoked or used up, and neither to
// somebody whose membership ended after it was made. Whether that account then gets in is for join to say: a
// deactivated member or an account without a name does not.
func (s *Service) refusal(ctx context.Context, queries *dbgen.Queries, presented presentedInvitation) error {
	invitation, space := presented.invitation, presented.space
	if !s.open(invitation, space) {
		return apierror.InvitationGone()
	}
	if invitation.Kind == kindEmail {
		forAccount, err := queries.InvitationIsFor(ctx, dbgen.InvitationIsForParams{SpaceID: space.ID, ID: invitation.ID, Email: presented.account.Email})
		if err != nil {
			return fmt.Errorf("compare invited address: %w", err)
		}
		if !forAccount {
			return apierror.InvitationNotForYou()
		}
	}
	return predatesEnd(ctx, queries, space.ID, invitation.ID, presented.account.ID)
}

// PreviewInvitation shows where the link with this token leads, before anybody accepts it.
func (s *Service) PreviewInvitation(ctx context.Context, actor Actor, token string) (openapi.InvitationPreview, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return openapi.InvitationPreview{}, apierror.NotFound()
	}
	var preview openapi.InvitationPreview
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		queries := work.Queries
		if err := tenant.PresentInvitationToken(ctx, work.Tx, hash); err != nil {
			return err
		}
		presented, err := invitationBehind(ctx, queries, actor.AccountID, hash)
		if err != nil {
			return err
		}
		invitation, space := presented.invitation, presented.space
		_, err = queries.GetActiveMembership(ctx, dbgen.GetActiveMembershipParams{SpaceID: space.ID, AccountID: &presented.account.ID})
		member := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("check membership: %w", err)
		}
		switch {
		case member && space.DeletedAt != nil:
			return apierror.InvitationGone()
		case member:
			// Nothing left to accept, but the link still leads somewhere: into the space.
		default:
			if err := s.refusal(ctx, queries, presented); err != nil {
				return err
			}
		}
		invited := openapi.InvitedSpace{Name: space.Name, Icon: space.Icon}
		if picture := space.IconImageID; picture != nil {
			// Whoever is invited gets the picture through the invitation. A member has the address of the
			// space, which holds whatever has become of the invitation.
			address := urls.InvitationIcon(token, picture.String())
			if member {
				address = urls.SpaceIcon(space.ID.String(), picture.String())
			}
			invited.IconUrl = &address
		}
		preview = openapi.InvitationPreview{
			Space:         invited,
			Kind:          openapi.InvitationKind(invitation.Kind),
			Role:          openapi.InvitedRole(invitation.Role),
			ExpiresAt:     invitation.ExpiresAt,
			AlreadyMember: member,
		}
		return nil
	})
	return preview, err
}

// InvitationIcon returns the picture of the space the link with this token leads to, for whoever the
// invitation is open to: the one PreviewInvitation shows the space to before they join. Everybody else is
// told that there is nothing, whatever the preview would say: a picture explains nothing, so its answer
// gives away no more than that of a token nobody handed out. That holds for a member behind a link that no
// longer counts as well; the preview names the address of the space to them.
func (s *Service) InvitationIcon(ctx context.Context, actor Actor, token string) (pictures.Picture, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return pictures.Picture{}, apierror.NotFound()
	}
	var picture pictures.Picture
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		if err := tenant.PresentInvitationToken(ctx, work.Tx, hash); err != nil {
			return err
		}
		presented, err := invitationBehind(ctx, work.Queries, actor.AccountID, hash)
		if err == nil {
			err = s.refusal(ctx, work.Queries, presented)
		}
		var refused *apierror.Error
		if errors.As(err, &refused) {
			switch refused.Code {
			case apierror.CodeInvitationGone, apierror.CodeInvitationNotForYou, apierror.CodeMembershipEnded:
				return apierror.NotFound()
			}
		}
		if err != nil {
			return err
		}
		// The schema shows the picture of a space behind an open invitation to whoever presents its token.
		row, err := work.Queries.GetSpaceIcon(ctx, presented.space.ID)
		picture, err = pictureOf(row.ID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}

// convertImported makes the stand-in an import made for the address of an account its membership, and reports whether
// there is one. An account has confirmed its address, so nobody becomes somebody else. Whom the stand-in stood for is
// known no more afterwards. The caller holds the lock of the space.
func convertImported(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, account dbgen.LockAccountRow, role authz.Role, guestUntil *time.Time) (uuid.UUID, bool, error) {
	memberID, err := queries.GetImportedMemberByEmail(ctx, dbgen.GetImportedMemberByEmailParams{SpaceID: spaceID, Email: account.Email})
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("look for stand-in of import: %w", err)
	}
	converted, err := queries.ConvertImportedMember(ctx, dbgen.ConvertImportedMemberParams{
		SpaceID: spaceID, ID: memberID, AccountID: &account.ID, Role: string(role), GuestUntil: guestUntil,
	})
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("turn stand-in of import into membership: %w", err)
	}
	if err := queries.DeleteImportedMember(ctx, dbgen.DeleteImportedMemberParams{SpaceID: spaceID, MemberID: memberID}); err != nil {
		return uuid.Nil, false, fmt.Errorf("forget whom a stand-in stood for: %w", err)
	}
	return memberID, converted > 0, nil
}

// join makes the account a member of the space an invitation leads to. The transaction belongs to the
// account, holds the lock on it and has entered the space. It reports whether a membership began; somebody
// who is a member already gets the one they have, and the invitation stays unused.
func (s *Service) join(ctx context.Context, work *tenant.Account, account dbgen.LockAccountRow, spaceID, invitationID uuid.UUID) (openapi.InvitationAcceptance, bool, error) {
	var none openapi.InvitationAcceptance
	queries := work.Queries
	// Joining waits its turn behind everything else that changes the members of the space, in the same
	// order as there: account, space, then the invitation. Two people who use the last place of a link at
	// once take turns, and nobody joins through an invitation that is being revoked.
	space, err := queries.LockSpace(ctx, spaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, apierror.NotFound()
	}
	if err != nil {
		return none, false, fmt.Errorf("lock space of invitation: %w", err)
	}
	// The channels a new member is put into come before the invitation and the member (AGENTS.md): the
	// default channels for a member, those of the invitation for a guest. Which of the two the invitation
	// gives is read only once it is locked, so both are locked here; under the lock of the space neither
	// changes. An invitation for a member has no channels, one for a guest locks the defaults for nothing.
	change := chat.Change{Tx: work.Tx, Queries: queries, Outbox: work.Outbox, SpaceID: spaceID}
	guestChannels, err := s.channels.InvitedJoining(ctx, change, invitationID)
	if err != nil {
		return none, false, err
	}
	invitation, err := queries.LockInvitation(ctx, dbgen.LockInvitationParams{SpaceID: spaceID, ID: invitationID})
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, apierror.NotFound()
	}
	if err != nil {
		return none, false, fmt.Errorf("lock invitation: %w", err)
	}
	membership, err := queries.GetMembershipOfAccount(ctx, dbgen.GetMembershipOfAccountParams{SpaceID: spaceID, AccountID: &account.ID})
	known := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return none, false, fmt.Errorf("load membership: %w", err)
	}

	viewer := authz.Member{
		ID: membership.ID, SpaceID: spaceID, AccountID: account.ID, Away: membership.Away, Colors: membership.Colors,
	}.As(authz.Stored(membership.Role, membership.RoleID, membership.RoleName, membership.RolePermissions), tenant.SettingsOf(space))
	if known && membership.Status == statusActive {
		if space.DeletedAt != nil {
			return none, false, apierror.InvitationGone()
		}
		member, err := loadMember(ctx, queries, viewer, spaceID, membership.ID)
		if err != nil {
			return none, false, err
		}
		return openapi.InvitationAcceptance{Space: spaceView(space, viewer), Member: member}, false, nil
	}
	if !s.open(invitation, space) {
		return none, false, apierror.InvitationGone()
	}
	if invitation.Kind == kindEmail {
		forAccount, err := queries.InvitationIsFor(ctx, dbgen.InvitationIsForParams{SpaceID: spaceID, ID: invitationID, Email: account.Email})
		if err != nil {
			return none, false, fmt.Errorf("compare invited address: %w", err)
		}
		if !forAccount {
			return none, false, apierror.InvitationNotForYou()
		}
	}
	if known && membership.Status == statusDeactivated {
		return none, false, apierror.MemberDeactivated()
	}
	if known {
		if err := predatesEnd(ctx, queries, spaceID, invitationID, account.ID); err != nil {
			return none, false, err
		}
	}
	// Members of a space are shown by name; nobody gets into one without.
	if account.Name == "" {
		return none, false, apierror.NameRequired()
	}
	if err := checkMembershipLimit(ctx, queries); err != nil {
		return none, false, err
	}
	// The invitation is used once more: who may see the invitations of the space hears of it, as of before
	// the new member is one of them, and so does the account an invitation by e-mail is for.
	if err := invitationsChanged(ctx, queries, work.Outbox, space, invitation.Email); err != nil {
		return none, false, err
	}

	// The invitation gives the role, a guest also the end date; whoever was removed and comes back gets
	// what the invitation says, not what they had: no role of the space either.
	viewer = viewer.As(authz.BuiltIn(authz.Role(invitation.Role)), tenant.SettingsOf(space))
	var guestUntil *time.Time
	if viewer.Role() == authz.RoleGuest {
		guestUntil = invitation.GuestUntil
	}
	if known {
		// Somebody who was removed comes back under the member id they had: what they wrote is theirs again. The
		// stand-ins they had meanwhile make way for that membership (docs/specification.md 3.27).
		standIns, err := chat.StandInsOf(ctx, queries, spaceID, account.ID)
		if err != nil {
			return none, false, err
		}
		previous, err := queries.LockMember(ctx, dbgen.LockMemberParams{SpaceID: spaceID, ID: membership.ID})
		if err != nil {
			return none, false, fmt.Errorf("lock former membership: %w", err)
		}
		err = queries.UpdateMembership(ctx, dbgen.UpdateMembershipParams{
			SpaceID: spaceID, ID: membership.ID,
			Role: string(viewer.Role()), Status: statusActive, DisplayName: previous.DisplayName, GuestUntil: guestUntil,
		})
		if err != nil {
			return none, false, fmt.Errorf("restore membership: %w", err)
		}
		if err := queries.ForgetImportedAddress(ctx, dbgen.ForgetImportedAddressParams{SpaceID: spaceID, AccountID: account.ID}); err != nil {
			return none, false, fmt.Errorf("forget whom a stand-in stood for: %w", err)
		}
		for _, standIn := range standIns {
			if err := s.channels.StandInReturned(ctx, change, standIn, membership.ID); err != nil {
				return none, false, err
			}
		}
	} else if viewer.ID, err = s.newMembership(ctx, change, account, viewer.Role(), guestUntil); err != nil {
		return none, false, err
	}
	if err := queries.CountInvitationUse(ctx, dbgen.CountInvitationUseParams{SpaceID: spaceID, ID: invitationID}); err != nil {
		return none, false, fmt.Errorf("count use of invitation: %w", err)
	}
	err = audit.Record(ctx, queries, spaceID, audit.Event{
		Action:     audit.MemberJoined,
		Actor:      viewer.ID,
		TargetType: audit.TargetMember,
		Target:     viewer.ID,
		Data:       map[string]any{"invitation": invitationID.String(), "kind": invitation.Kind, "role": string(viewer.Role())},
	})
	if err != nil {
		return none, false, err
	}
	change.Actor = viewer.ID
	if viewer.Role() == authz.RoleGuest {
		err = s.channels.GuestJoined(ctx, change, viewer.ID, guestChannels)
		// Which channels the invitation put the guest into is on record with each of them, as when somebody adds
		// a guest by hand: the invitation and its channels are gone once it is removed.
		for i := 0; err == nil && i < len(guestChannels); i++ {
			err = audit.Record(ctx, queries, spaceID, audit.Event{
				Action: audit.ChannelMemberAdded, Actor: viewer.ID, TargetType: audit.TargetConversation, Target: guestChannels[i].ID,
				Data: map[string]any{"member": viewer.ID.String(), "invitation": invitationID.String()},
			})
		}
	} else {
		err = s.channels.MemberJoined(ctx, change, viewer.ID)
	}
	if err != nil {
		return none, false, err
	}
	if err := membersChanged(ctx, queries, work.Outbox, spaceID, viewer.ID); err != nil {
		return none, false, err
	}
	membershipsChanged(work.Outbox, &account.ID)
	member, err := loadMember(ctx, queries, viewer, spaceID, viewer.ID)
	if err != nil {
		return none, false, err
	}
	return openapi.InvitationAcceptance{Space: spaceView(space, viewer), Member: member}, true, nil
}

// newMembership gives an account that has never belonged to the space of change a membership there and returns its ID.
// The caller holds the locks of the account and of the space. Whoever wrote in an imported workspace under the address
// of the account finds their messages here: their stand-in becomes their membership (docs/specification.md 3.34).
// Somebody who took part in a shared channel from another space as a stand-in here takes part as a member of this space
// from now on (3.27).
func (s *Service) newMembership(ctx context.Context, change chat.Change, account dbgen.LockAccountRow, role authz.Role, guestUntil *time.Time) (uuid.UUID, error) {
	queries, spaceID := change.Queries, change.SpaceID
	standIns, err := chat.StandInsOf(ctx, queries, spaceID, account.ID)
	if err != nil {
		return uuid.Nil, err
	}
	memberID, found, err := convertImported(ctx, queries, spaceID, account, role, guestUntil)
	if err != nil {
		return uuid.Nil, err
	}
	switch {
	case found:
		// Every stand-in of a shared channel makes way for it.
	case len(standIns) > 0:
		// The oldest stand-in becomes the membership: what they wrote here keeps its author. Any other makes way for it.
		memberID = standIns[0].MemberID
		err = queries.ConvertStandIn(ctx, dbgen.ConvertStandInParams{
			SpaceID: spaceID, ID: memberID, AccountID: &account.ID, Role: string(role), GuestUntil: guestUntil,
		})
		if err != nil {
			return uuid.Nil, fmt.Errorf("turn stand-in into membership: %w", err)
		}
		if err := s.channels.StandInJoined(ctx, change, standIns[0]); err != nil {
			return uuid.Nil, err
		}
		standIns = standIns[1:]
	default:
		if memberID, err = uuid.NewV7(); err != nil {
			return uuid.Nil, err
		}
		err = queries.CreateMembership(ctx, dbgen.CreateMembershipParams{
			SpaceID: spaceID, ID: memberID, AccountID: &account.ID, Role: string(role), GuestUntil: guestUntil,
		})
		if err != nil {
			return uuid.Nil, fmt.Errorf("create membership: %w", err)
		}
	}
	for _, standIn := range standIns {
		if err := s.channels.StandInReturned(ctx, change, standIn, memberID); err != nil {
			return uuid.Nil, err
		}
	}
	return memberID, nil
}

func lockAccount(ctx context.Context, queries *dbgen.Queries, accountID uuid.UUID) (dbgen.LockAccountRow, error) {
	account, err := queries.LockAccount(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.LockAccountRow{}, apierror.Unauthenticated()
	}
	if err != nil {
		return dbgen.LockAccountRow{}, fmt.Errorf("lock account: %w", err)
	}
	return account, nil
}

// AcceptInvitation makes the account a member through the link with this token.
func (s *Service) AcceptInvitation(ctx context.Context, actor Actor, token string) (openapi.InvitationAcceptance, bool, error) {
	hash, ok := secret.HashToken(token)
	if !ok {
		return openapi.InvitationAcceptance{}, false, apierror.NotFound()
	}
	var acceptance openapi.InvitationAcceptance
	var created bool
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		tx, queries := work.Tx, work.Queries
		account, err := lockAccount(ctx, queries, actor.AccountID)
		if err != nil {
			return err
		}
		if err := tenant.PresentInvitationToken(ctx, tx, hash); err != nil {
			return err
		}
		// Read without a lock first: until the transaction stands in the space of the invitation, the
		// schema lets it see the invitation but not lock it.
		found, err := queries.GetInvitationByTokenHash(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load invitation: %w", err)
		}
		if err := tenant.Enter(ctx, tx, found.SpaceID); err != nil {
			return err
		}
		acceptance, created, err = s.join(ctx, work, account, found.SpaceID, found.ID)
		return err
	})
	return acceptance, created, err
}

type accountInvitationCursor struct {
	ExpiresAt time.Time `json:"e"`
	ID        uuid.UUID `json:"i"`
}

// ListAccountInvitations returns a page of the open invitations to the address of the account, across
// spaces. It is what the space switcher offers to accept.
func (s *Service) ListAccountInvitations(ctx context.Context, actor Actor, cursor *string, limit *int) (openapi.AccountInvitationList, error) {
	var list openapi.AccountInvitationList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position accountInvitationCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	err = s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		list = openapi.AccountInvitationList{Items: []openapi.AccountInvitation{}}
		queries := work.Queries
		account, err := queries.GetAccount(ctx, actor.AccountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("load account: %w", err)
		}
		rows, err := queries.ListInvitationsForEmail(ctx, dbgen.ListInvitationsForEmailParams{
			Email:          account.Email,
			AccountID:      &account.ID,
			AfterExpiresAt: position.ExpiresAt,
			AfterID:        position.ID,
			MaxRows:        int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list invitations of account: %w", err)
		}
		rows, more := page.Next(rows, size)
		for _, row := range rows {
			space := openapi.InvitedSpace{Name: row.SpaceName, Icon: row.SpaceIcon}
			if picture := row.SpaceIconImageID; picture != nil {
				address := urls.AccountInvitationIcon(row.ID.String(), picture.String())
				space.IconUrl = &address
			}
			list.Items = append(list.Items, openapi.AccountInvitation{
				Id:        row.ID,
				Space:     space,
				InvitedBy: row.InvitedByName,
				Role:      openapi.InvitedRole(row.Role),
				ExpiresAt: row.ExpiresAt,
			})
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(accountInvitationCursor{ExpiresAt: last.ExpiresAt, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// AccountInvitationIcon returns the picture of the space behind an invitation sent to the address of the
// account, as long as ListAccountInvitations offers that invitation. No token is needed: the address, which
// the sign-in has confirmed, is what the invitation is bound to.
func (s *Service) AccountInvitationIcon(ctx context.Context, actor Actor, invitationID uuid.UUID) (pictures.Picture, error) {
	var picture pictures.Picture
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		account, err := work.Queries.GetAccount(ctx, actor.AccountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("load account: %w", err)
		}
		row, err := work.Queries.GetInvitedSpaceIcon(ctx, dbgen.GetInvitedSpaceIconParams{
			ID: invitationID, Email: account.Email, AccountID: &account.ID,
		})
		picture, err = pictureOf(row.ID, row.MediaType, row.Data, err)
		return err
	})
	return picture, err
}

// AcceptAccountInvitation makes the account a member through an invitation sent to its address. No token
// is needed: the address, which the sign-in has confirmed, is what the invitation is bound to.
func (s *Service) AcceptAccountInvitation(ctx context.Context, actor Actor, invitationID uuid.UUID) (openapi.InvitationAcceptance, bool, error) {
	var acceptance openapi.InvitationAcceptance
	var created bool
	err := s.tenants.AsAccount(ctx, actor.AccountID, func(work *tenant.Account) error {
		tx, queries := work.Tx, work.Queries
		account, err := lockAccount(ctx, queries, actor.AccountID)
		if err != nil {
			return err
		}
		found, err := queries.GetInvitationForEmail(ctx, dbgen.GetInvitationForEmailParams{ID: invitationID, Email: account.Email})
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load invitation: %w", err)
		}
		if err := tenant.Enter(ctx, tx, found.SpaceID); err != nil {
			return err
		}
		acceptance, created, err = s.join(ctx, work, account, found.SpaceID, found.ID)
		return err
	})
	return acceptance, created, err
}

// InvitedAddress is what the sign-in needs to know about the invitation somebody arrives with.
type InvitedAddress struct {
	Email string
	// Registered reports whether an account with this address exists; if not, the person registers first.
	Registered bool
}

// AddressOf returns the address an open e-mail invitation is bound to. ok is false for a link invitation
// and for anything that cannot be accepted any more. The caller is not signed in; the token is all it has.
func (s *Service) AddressOf(ctx context.Context, token string) (address InvitedAddress, ok bool, err error) {
	hash, valid := secret.HashToken(token)
	if !valid {
		return InvitedAddress{}, false, nil
	}
	err = s.tenants.Unbound(ctx, func(tx pgx.Tx, queries *dbgen.Queries) error {
		address, ok = InvitedAddress{}, false
		if err := tenant.PresentInvitationToken(ctx, tx, hash); err != nil {
			return err
		}
		invitation, err := queries.GetInvitationByTokenHash(ctx, hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load invitation: %w", err)
		}
		space, err := queries.GetSpace(ctx, invitation.SpaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load space of invitation: %w", err)
		}
		if invitation.Kind != kindEmail || invitation.Email == nil || !s.open(invitation, space) {
			return nil
		}
		registered, err := queries.AccountExistsWithEmail(ctx, *invitation.Email)
		if err != nil {
			return fmt.Errorf("look up account of invited address: %w", err)
		}
		address, ok = InvitedAddress{Email: *invitation.Email, Registered: registered}, true
		return nil
	})
	return address, ok, err
}
