// Package tenant is the one place that decides in which space a piece of work happens. Every access to
// tenant data runs in a transaction opened here: it tells PostgreSQL who acts and in which space, and the
// row-level security rules of the schema compare against that. A query that forgets its filter therefore
// returns nothing instead of rows of another space (docs/specification.md 5.5).
package tenant

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
)

// Outbox collects the events of a transaction. They go out once the transaction is committed and not at
// all when it is not: nobody hears of a change that did not happen (AGENTS.md, Mandantentrennung). Next to them
// it collects what happened in conversations (Occur), for the bots that subscribed to them and for the workflows
// that start on it: what follows from it is queued in the same transaction, just before it commits (Subscribers).
type Outbox struct {
	batch    []events.Event
	occurred []Occurrence
}

// Emit notes an event for whoever listens on subject (events.ToConversation and its siblings); payload is
// one of the event schemas of the API description.
func (o *Outbox) Emit(subject string, payload any) {
	o.batch = append(o.batch, events.Event{Subject: subject, Payload: payload})
}

// Occur notes what happened in a conversation, for the bots that subscribed to hear of it and the workflows that
// start on it.
func (o *Outbox) Occur(occurrence Occurrence) {
	o.occurred = append(o.occurred, occurrence)
}

// OccurrenceKind is what happened in a conversation, as the subscriptions of bots tell it
// (docs/specification.md 3.26). That a bot was mentioned, added or removed follows from these.
type OccurrenceKind string

const (
	MessageCreated  OccurrenceKind = "message.created"
	MessageChanged  OccurrenceKind = "message.changed"
	MessageDeleted  OccurrenceKind = "message.deleted"
	ReactionAdded   OccurrenceKind = "reaction.added"
	ReactionRemoved OccurrenceKind = "reaction.removed"
	MemberJoined    OccurrenceKind = "member.joined"
	MemberLeft      OccurrenceKind = "member.left"
	// EveryoneJoined is the people of the space who did not belong to a channel joining it at once, when it becomes
	// the main channel or a default channel that takes them in. It names nobody: who joined is who joined at the
	// moment of the transaction. The subscriptions of bots hear nothing of it (docs/specification.md 3.26), the
	// workflows that welcome whoever joins do (3.25).
	EveryoneJoined OccurrenceKind = "everyone.joined"
)

// Occurrence is one thing that happened in a conversation. Unlike an event to browsers it says who did what to
// whom: the calls of a subscription carry the data, and a browser's event is too coarse for them (who joined a
// channel is not in it).
type Occurrence struct {
	Kind           OccurrenceKind
	SpaceID        uuid.UUID
	ConversationID uuid.UUID
	// MessageID is the message of a message or a reaction.
	MessageID uuid.UUID
	// MemberID is who joined or left, or who reacted; nobody for EveryoneJoined.
	MemberID uuid.UUID
	// Emoji is the reaction, as the message carries it.
	Emoji string
	// Mentioned are the members a new message names, or an edit names anew.
	Mentioned []uuid.UUID
	// Actor is who caused it: the bot of a subscription hears nothing of what it did itself.
	Actor uuid.UUID
}

// Subscribers queues what follows from what a transaction let happen, in that transaction and right before it
// commits: the calls of the subscriptions of bots, the job that starts workflows. A change and what it causes exist
// together or not at all. An error rolls the transaction back.
type Subscribers interface {
	Enqueue(ctx context.Context, tx pgx.Tx, occurred []Occurrence) error
}

// Publisher sends what a transaction has collected (events.Publisher).
type Publisher interface {
	Publish(ctx context.Context, batch []events.Event)
}

// Scope is a transaction bound to one space.
type Scope struct {
	Tx      pgx.Tx
	Queries *dbgen.Queries
	// Member is who acts. It is the zero value when the system acts (InSpaceAsSystem).
	Member authz.Member
	Space  dbgen.Space
	// Outbox takes the events of the change (Emit).
	Outbox *Outbox
	// Via is the name of the application the person acts through; nil without one. What they write then carries it
	// (docs/specification.md 3.30).
	Via    *string
	access Access
	// who is whom the transaction was opened for; Lock reads their membership again.
	who Principal
}

// Emit notes an event that goes out when the transaction is committed.
func (s *Scope) Emit(subject string, payload any) {
	s.Outbox.Emit(subject, payload)
}

// Lock puts the transaction in a row with everything else that changes members, roles and invitations of
// the space, and reads again what was read before the wait: the space, and the role of who acts with what it
// allows, a role of the space included: whoever changes one takes this lock as well. Somebody who lost the membership or a role in the meantime acts with what is left of it. Every such change takes
// this lock before it locks a member or an invitation, so that two of them never wait for each other.
func (s *Scope) Lock(ctx context.Context) error {
	space, err := s.Queries.LockSpace(ctx, s.Space.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apierror.NotFound()
	}
	if err != nil {
		return fmt.Errorf("lock space: %w", err)
	}
	s.Space = space
	if s.Member.ID == uuid.Nil {
		return nil
	}
	membership, err := s.who.membership(ctx, s.Queries, space.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return apierror.NotFound()
	}
	if err != nil {
		return fmt.Errorf("check membership: %w", err)
	}
	s.Member.Away = membership.Away
	s.Member.Colors = membership.Colors
	s.Member = s.Member.As(membership.Held, SettingsOf(space))
	if !admits(space, s.Member, s.access) || !s.open() {
		return apierror.NotFound()
	}
	return nil
}

// open reports whether the space lets in the way the principal comes: everybody but an application, and an
// application while the space allows it to the person who connected it.
func (s *Scope) open() bool {
	return s.who.Connection == uuid.Nil || (InUse(s.Space) && s.Member.CanConnectApps())
}

// SettingsOf returns what a space allows its plain members and its guests.
func SettingsOf(space dbgen.Space) authz.Settings {
	return authz.Settings{
		MembersMayInvite:         space.MembersMayInvite,
		MembersMayCreateChannels: space.MembersMayCreateChannels,
		MembersMayMentionChannel: space.MembersMayMentionChannel,
		GuestsMayMentionChannel:  space.GuestsMayMentionChannel,
		MembersMayManageBots:     space.MembersMayManageBots,
		MembersMayManageGroups:   space.MembersMayManageGroups,
		MembersMayAddEmoji:       space.MembersMayAddEmoji,
		MembersMayConnectApps:    space.MembersMayConnectApps,
	}
}

// Principal is who acts in a space: a person through the account of their session or through an application
// they connected (docs/specification.md 3.30), or a bot through one of its tokens (3.22). A bot has no
// account; its member ID names it, and it is a member of one space only.
type Principal struct {
	// AccountID is the account of a person; uuid.Nil for a bot.
	AccountID uuid.UUID
	// Bot is the member ID of a bot; uuid.Nil for a person.
	Bot uuid.UUID
	// Connection is the connection of the application the person acts through; uuid.Nil without one. It
	// narrows what the person reaches and adds nothing.
	Connection uuid.UUID
}

// Person is a principal acting through the account of their session.
func Person(accountID uuid.UUID) Principal {
	return Principal{AccountID: accountID}
}

// Bot is a principal acting through a token of the bot with this member ID.
func Bot(memberID uuid.UUID) Principal {
	return Principal{Bot: memberID}
}

// Application is a principal acting as the person with this account through an application they connected:
// only in the spaces the connection was allowed in, and only while those are open to applications.
func Application(accountID, connectionID uuid.UUID) Principal {
	return Principal{AccountID: accountID, Connection: connectionID}
}

// IsBot reports whether the principal is a bot.
func (p Principal) IsBot() bool {
	return p.Bot != uuid.Nil
}

// membershipRow is what InSpace and Lock read about the membership of whoever acts.
type membershipRow struct {
	ID   uuid.UUID
	Held authz.Held
	Away bool
	// A bot has no colors of its own.
	Colors *string
	// Application is the name of the one the person acts through; nil without.
	Application *string
}

// membership reads the active membership of the principal in the space: a person's by their account, a
// bot's by its member ID. A bot is never anything but a bot, whatever ID it is given; a person who acts through an
// application has none in a space their connection does not reach.
func (p Principal) membership(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID) (membershipRow, error) {
	if p.IsBot() {
		row, err := queries.GetActiveBotMembership(ctx, dbgen.GetActiveBotMembershipParams{SpaceID: spaceID, ID: p.Bot})
		// A bot has the role Member and none of the space (docs/specification.md 3.22).
		return membershipRow{ID: row.ID, Held: authz.BuiltIn(authz.Role(row.Role)), Away: row.Away}, err
	}
	if p.AccountID == uuid.Nil {
		return membershipRow{}, pgx.ErrNoRows
	}
	if p.Connection != uuid.Nil {
		row, err := queries.GetConnectedMembership(ctx, dbgen.GetConnectedMembershipParams{
			SpaceID: spaceID, AccountID: &p.AccountID, ConnectionID: p.Connection,
		})
		held := authz.Stored(row.Role, row.RoleID, row.RoleName, row.RolePermissions)
		return membershipRow{ID: row.ID, Held: held, Away: row.Away, Colors: row.Colors, Application: &row.Application}, err
	}
	row, err := queries.GetActiveMembership(ctx, dbgen.GetActiveMembershipParams{SpaceID: spaceID, AccountID: &p.AccountID})
	held := authz.Stored(row.Role, row.RoleID, row.RoleName, row.RolePermissions)
	return membershipRow{ID: row.ID, Held: held, Away: row.Away, Colors: row.Colors}, err
}

type Tenants struct {
	pool      *pgxpool.Pool
	publisher Publisher
	// subscribers queue what follows from what transactions let happen, in this order; none where nobody does.
	subscribers []Subscribers
}

// New returns the way into tenant data. publisher sends the events of committed transactions; a role
// without a connection to NATS passes nil, and what its transactions emit goes nowhere.
func New(pool *pgxpool.Pool, publisher Publisher) *Tenants {
	return &Tenants{pool: pool, publisher: publisher}
}

// Subscribe adds what queues what follows from what transactions let happen: the calls of event subscriptions, the
// starts of workflows. It is called once for each, while the role is put together; until then nothing is queued.
func (t *Tenants) Subscribe(subscribers Subscribers) {
	t.subscribers = append(t.subscribers, subscribers)
}

func (t *Tenants) inTx(ctx context.Context, fn func(tx pgx.Tx, outbox *Outbox) error) error {
	return t.inTxWith(ctx, pgx.TxOptions{}, fn)
}

// inTxWith runs fn in a transaction, once more if it ends in a deadlock (db.Repeat): every way into tenant data comes
// through here, so what fn fills outside of itself, it has to begin anew. Each run has an outbox of its own.
func (t *Tenants) inTxWith(ctx context.Context, options pgx.TxOptions, fn func(tx pgx.Tx, outbox *Outbox) error) error {
	return db.Repeat(ctx, func() error { return t.once(ctx, options, fn) })
}

func (t *Tenants) once(ctx context.Context, options pgx.TxOptions, fn func(tx pgx.Tx, outbox *Outbox) error) error {
	tx, err := t.pool.BeginTx(ctx, options)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	outbox := &Outbox{}
	if err := fn(tx, outbox); err != nil {
		return err
	}
	if len(outbox.occurred) > 0 {
		for _, subscribers := range t.subscribers {
			if err := subscribers.Enqueue(ctx, tx, outbox.occurred); err != nil {
				return fmt.Errorf("queue what follows from a change: %w", err)
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	if t.publisher != nil && len(outbox.batch) > 0 {
		// The change is committed; a caller who has gone away in the meantime does not take its events back.
		t.publisher.Publish(context.WithoutCancel(ctx), outbox.batch)
	}
	return nil
}

// The settings end with the transaction (third argument), so a connection goes back to the pool without them.
func setAccount(ctx context.Context, tx pgx.Tx, accountID uuid.UUID) error {
	if _, err := tx.Exec(ctx, "select set_config('nacho.account_id', $1, true)", accountID.String()); err != nil {
		return fmt.Errorf("bind transaction to account: %w", err)
	}
	return nil
}

func setSpace(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) error {
	if _, err := tx.Exec(ctx, "select set_config('nacho.space_id', $1, true)", spaceID.String()); err != nil {
		return fmt.Errorf("bind transaction to space: %w", err)
	}
	return nil
}

// Account is a transaction that knows who acts, but no space.
type Account struct {
	Tx      pgx.Tx
	Queries *dbgen.Queries
	// Outbox takes the events of the change.
	Outbox *Outbox
}

// AsAccount runs fn in a transaction that knows who acts, but no space: for what an account sees across
// spaces (its memberships, invitations addressed to it) and for the steps that lead into a space (Enter). fn may run
// twice (inTxWith).
func (t *Tenants) AsAccount(ctx context.Context, accountID uuid.UUID, fn func(work *Account) error) error {
	// A bot has no account and sees nothing across spaces; whatever asks this without one asks by mistake.
	if accountID == uuid.Nil {
		return apierror.Unauthenticated()
	}
	return t.inTx(ctx, func(tx pgx.Tx, outbox *Outbox) error {
		if err := setAccount(ctx, tx, accountID); err != nil {
			return err
		}
		return fn(&Account{Tx: tx, Queries: dbgen.New(tx), Outbox: outbox})
	})
}

// Reaches returns which spaces who sees across spaces: every one of their own for a person at the web client, those
// their connection reaches at the moment for one who acts through an application. Whatever answers an account across
// spaces leaves the others out.
func (a *Account) Reaches(ctx context.Context, who Principal) (func(spaceID uuid.UUID) bool, error) {
	if who.Connection == uuid.Nil {
		return func(uuid.UUID) bool { return true }, nil
	}
	rows, err := a.Queries.ListConnectedSpaces(ctx, dbgen.ListConnectedSpacesParams{AccountID: who.AccountID, ConnectionID: who.Connection})
	if err != nil {
		return nil, fmt.Errorf("list spaces of a connection: %w", err)
	}
	reached := make(map[uuid.UUID]bool, len(rows))
	for _, row := range rows {
		settings := authz.Settings{MembersMayConnectApps: row.MembersMayConnectApps}
		reached[row.ID] = authz.Member{}.As(authz.BuiltIn(authz.Role(row.MemberRole)), settings).CanConnectApps()
	}
	return func(spaceID uuid.UUID) bool { return reached[spaceID] }, nil
}

// Enter binds a transaction of AsAccount to a space the account is about to join or has just created.
// Everything else goes through InSpace, which checks the membership first.
func Enter(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) error {
	return setSpace(ctx, tx, spaceID)
}

// PresentInvitationToken lets the transaction see the invitation with this token and, while the invitation
// is open, the space it leads to with the picture that is its icon.
func PresentInvitationToken(ctx context.Context, tx pgx.Tx, tokenHash []byte) error {
	if _, err := tx.Exec(ctx, "select set_config('nacho.invitation_token', encode($1, 'hex'), true)", tokenHash); err != nil {
		return fmt.Errorf("present invitation token: %w", err)
	}
	return nil
}

// Access says which spaces InSpace lets a member into.
type Access int

const (
	// Live is the normal case: the space is in use (InUse).
	Live Access = iota
	// IncludingClosed also admits owners of a space that is deleted but can still be restored, or that a platform
	// admin has suspended. Nothing but looking at the space with its deletion and suspension, deleting it, taking
	// the deletion back, the icon that shows the space meanwhile and its export uses this.
	IncludingClosed
	// OwnPart admits every active member into a space that is suspended, or deleted but can still be restored, to read
	// what Nacho holds about them there: The account export (Auskunft) uses it, and nothing else. Its
	// transaction is read-only, so it changes nothing in the space, whoever calls it.
	OwnPart
)

// InUse reports whether a space is in use: neither deleted nor suspended by a platform admin (docs/specification.md
// 3.2, 3.37). Nobody works in one that is not, and nothing is sent, received or notified there. InSpace asks for whoever
// acts; whatever works in a space for the system or for an address of the space asks here itself, and never looks at the
// deletion alone.
func InUse(space dbgen.Space) bool {
	return space.DeletedAt == nil && space.SuspendedAt == nil
}

// admits reports whether member gets into space: always into one that is in use, into another only where the
// caller asked for those as well, as owner or for what is the member's own.
func admits(space dbgen.Space, member authz.Member, access Access) bool {
	return InUse(space) || access == OwnPart || (access == IncludingClosed && member.SeesClosedSpace())
}

// InSpace runs fn in a transaction bound to the space, after it has made sure that who acts is an active
// member: a person through their account, a bot through its member ID. Whoever is not gets the same answer
// as for a space that does not exist: nothing reveals that the space is there. This is the central check for
// access to a space (docs/specification.md 5.3). A bot's transaction knows no account, so that whatever the
// schema shows an account across spaces stays hidden from it. fn may run twice (inTxWith).
func (t *Tenants) InSpace(ctx context.Context, who Principal, spaceID uuid.UUID, access Access, fn func(scope *Scope) error) error {
	var options pgx.TxOptions
	if access == OwnPart {
		options.AccessMode = pgx.ReadOnly
	}
	return t.inTxWith(ctx, options, func(tx pgx.Tx, outbox *Outbox) error {
		if !who.IsBot() {
			if err := setAccount(ctx, tx, who.AccountID); err != nil {
				return err
			}
		}
		if err := setSpace(ctx, tx, spaceID); err != nil {
			return err
		}
		queries := dbgen.New(tx)
		membership, err := who.membership(ctx, queries, spaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("check membership: %w", err)
		}
		space, err := queries.GetSpace(ctx, spaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load space: %w", err)
		}
		member := authz.Member{
			ID: membership.ID, SpaceID: spaceID, AccountID: who.AccountID,
			Away: membership.Away, Bot: who.IsBot(), Colors: membership.Colors,
		}.As(membership.Held, SettingsOf(space))
		scope := &Scope{
			Tx: tx, Queries: queries, Member: member, Space: space, Outbox: outbox, Via: membership.Application, access: access, who: who,
		}
		if !admits(space, member, access) || !scope.open() {
			return apierror.NotFound()
		}
		return fn(scope)
	})
}

// ErrSpaceGone means the space a job was queued for no longer exists.
var ErrSpaceGone = errors.New("tenant: space does not exist")

// InSpaceAsSystem runs fn bound to the space without a member: for jobs, which act on behalf of the system.
// A deleted space is included; the job decides what that means for it. fn may run twice (inTxWith).
func (t *Tenants) InSpaceAsSystem(ctx context.Context, spaceID uuid.UUID, fn func(scope *Scope) error) error {
	return t.inTx(ctx, func(tx pgx.Tx, outbox *Outbox) error {
		if err := setSpace(ctx, tx, spaceID); err != nil {
			return err
		}
		queries := dbgen.New(tx)
		space, err := queries.GetSpace(ctx, spaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrSpaceGone
		}
		if err != nil {
			return fmt.Errorf("load space: %w", err)
		}
		return fn(&Scope{Tx: tx, Queries: queries, Space: space, Outbox: outbox, access: IncludingClosed})
	})
}

// Unbound runs fn in a transaction that is bound to nothing. On its own it sees no tenant data at all; it
// is for the few questions across spaces that the schema answers through functions of their own, and for
// looking at an invitation whose token somebody presents before signing in (PresentInvitationToken). fn may run twice
// (inTxWith).
func (t *Tenants) Unbound(ctx context.Context, fn func(tx pgx.Tx, queries *dbgen.Queries) error) error {
	return t.inTx(ctx, func(tx pgx.Tx, _ *Outbox) error {
		return fn(tx, dbgen.New(tx))
	})
}
