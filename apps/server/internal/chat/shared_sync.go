package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/imaging"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// The jobs that copy between the two spaces of a shared conversation (docs/specification.md 5.14). Each reads the
// space it copies from in one transaction and writes the other space in another, both through InSpaceAsSystem:
// no transaction ever sees two spaces. A job copies the state it reads, not the change that queued it: one that
// runs late copies what is there by then, and one that a newer copy has overtaken changes nothing (the revision of a
// message, the count of member changes). So the jobs need no order among themselves and may run twice.

// sharedSnooze is how long a job waits for the other side to be ready: its link, or the root of a reply.
const sharedSnooze = 2 * time.Second

// sharedPatience is how long after a link began a job still waits for the other space to link its side. Past it,
// the other side has refused or ended the connection, and its end reaches this side as a job of its own.
const sharedPatience = time.Hour

// maxSharedMembers bounds how many members of a shared conversation the other space shows.
const maxSharedMembers = 10000

// errNotLinked is the other space not having linked its side yet.
var errNotLinked = errors.New("chat: the other side of the shared conversation is not linked yet")

// errShadowChanged is a stand-in that would change, found by a job that does not hold the lock of the space for it.
var errShadowChanged = errors.New("chat: a stand-in changed while the copy of a message waited")

// errRootMissing is a reply whose root the other space does not have yet.
var errRootMissing = errors.New("chat: the root of the reply has not been copied yet")

type mirroringKey struct{}

// whileMirroring marks ctx as the context of a copy from the other space: what it changes is not copied back.
func whileMirroring(ctx context.Context) context.Context {
	return context.WithValue(ctx, mirroringKey{}, true)
}

func mirroring(ctx context.Context) bool {
	mirrored, _ := ctx.Value(mirroringKey{}).(bool)
	return mirrored
}

// shareMessage has the other space copy a message of a shared conversation as it is now. It is called with every
// event about a message (emitMessage), except the events of a copy itself.
func (s *Service) shareMessage(ctx context.Context, scope *tenant.Scope, conversationID, messageID uuid.UUID) error {
	if mirroring(ctx) {
		return nil
	}
	link, err := activeLink(ctx, scope.Queries, scope.Space.ID, conversationID)
	if err != nil || link == nil {
		return err
	}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, SharedMessageArgs{SpaceID: scope.Space.ID, MessageID: messageID}, nil); err != nil {
		return fmt.Errorf("queue copy of message: %w", err)
	}
	return nil
}

// memberSource is a member as the other space is to show them.
type memberSource struct {
	id        uuid.UUID
	kind      string
	accountID *uuid.UUID
	name      string
	avatarID  *uuid.UUID
	// gone: the member's account is deleted or being deleted (markGone). Its stand-in is forgotten, whatever an earlier
	// read of the member said (docs/specification.md 3.1).
	gone bool
}

// markGone marks the sources whose account is deleted or being deleted. It asks in the space that writes the stand-ins,
// at the moment it writes them: a job that read the member before the deletion began does not name them after it.
func markGone(ctx context.Context, queries *dbgen.Queries, sources []memberSource) error {
	accounts := make([]uuid.UUID, 0, len(sources))
	for _, source := range sources {
		if source.accountID != nil {
			accounts = append(accounts, *source.accountID)
		}
	}
	if len(accounts) == 0 {
		return nil
	}
	gone, err := queries.ListGoneAccounts(ctx, accounts)
	if err != nil {
		return fmt.Errorf("look for deleted accounts: %w", err)
	}
	for i := range sources {
		sources[i].gone = sources[i].accountID != nil && slices.Contains(gone, *sources[i].accountID)
	}
	return nil
}

func sourceOf(row dbgen.GetSharedMemberSourceRow) memberSource {
	return memberSource{id: row.ID, kind: row.Kind, accountID: row.AccountID, name: row.Name, avatarID: row.AvatarID}
}

// shadow is the external member that stands for somebody of the other space here.
type shadow struct {
	id       uuid.UUID
	avatarID *uuid.UUID
	name     string
	space    string
	status   string
	// forgotten: the person deleted their account (SharedForgetWorker); no copy gives the stand-in a name again.
	forgotten bool
	// changed: the job created the member, gave it another name, or forgot it.
	changed bool
}

// stale reports whether the stand-in would change to show source as a member of peerSpaceName, so that writing it takes
// the lock of the space first.
func (found *shadow) stale(source memberSource, peerSpaceName string, join bool) bool {
	if found == nil {
		return true
	}
	if found.forgotten {
		return false
	}
	return source.gone || found.name != source.name || found.space != peerSpaceName || (join && found.status != statusActive)
}

// findShadow returns the external member that stands for a member of the other space, nil if there is none yet.
func findShadow(ctx context.Context, queries *dbgen.Queries, spaceID, peerSpaceID, peerMemberID uuid.UUID) (*shadow, error) {
	row, err := queries.GetExternalMember(ctx, dbgen.GetExternalMemberParams{SpaceID: spaceID, PeerSpaceID: peerSpaceID, PeerMemberID: peerMemberID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("look up external member: %w", err)
	}
	return &shadow{
		id: row.MemberID, avatarID: row.AvatarID, name: row.DisplayName, space: derefString(row.ExternalSpace), status: row.Status,
		forgotten: row.Forgotten,
	}, nil
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// ensureShadow returns the external member that stands for a member of the other space, created or renamed after
// it. Only who joins a conversation (join) is an active member; the copy of a message only needs its author, who
// counts as a former member until they join one, like everybody who belongs to no conversation shared with that space
// (RemoveUnsharedExternalMembers). The stand-in of a member whose account is gone (markGone) is forgotten: created
// without a name, or forgotten now. The caller holds the lock of the space.
func ensureShadow(ctx context.Context, scope *tenant.Scope, peerSpaceID uuid.UUID, peerSpaceName string, source memberSource, join bool) (shadow, error) {
	found, err := findShadow(ctx, scope.Queries, scope.Space.ID, peerSpaceID, source.id)
	if err != nil {
		return shadow{}, err
	}
	if found == nil {
		id, err := uuid.NewV7()
		if err != nil {
			return shadow{}, err
		}
		status, name, account := statusRemoved, source.name, source.accountID
		if join && !source.gone {
			status = statusActive
		}
		if source.gone {
			name, account = "", nil
		}
		err = scope.Queries.CreateExternalMembership(ctx, dbgen.CreateExternalMembershipParams{
			SpaceID: scope.Space.ID, ID: id, Status: status, DisplayName: name, ExternalSpace: &peerSpaceName,
		})
		if err != nil {
			return shadow{}, fmt.Errorf("create external member: %w", err)
		}
		err = scope.Queries.CreateExternalMember(ctx, dbgen.CreateExternalMemberParams{
			SpaceID: scope.Space.ID, MemberID: id, PeerSpaceID: peerSpaceID, PeerMemberID: source.id, PeerAccountID: account,
			Forgotten: source.gone,
		})
		if err != nil {
			return shadow{}, fmt.Errorf("note whom the external member stands for: %w", err)
		}
		return shadow{id: id, name: name, space: peerSpaceName, status: status, forgotten: source.gone, changed: true}, nil
	}
	if found.forgotten {
		return *found, nil
	}
	if source.gone {
		if err := forgetStandIn(ctx, scope, found.id); err != nil {
			return shadow{}, err
		}
		found.forgotten, found.changed, found.avatarID = true, true, nil
		return *found, nil
	}
	var status *string
	if join {
		active := statusActive
		status = &active
	}
	renamed, err := scope.Queries.UpdateExternalMembership(ctx, dbgen.UpdateExternalMembershipParams{
		SpaceID: scope.Space.ID, ID: found.id, DisplayName: source.name, ExternalSpace: peerSpaceName, Status: status,
	})
	if err != nil {
		return shadow{}, fmt.Errorf("rename external member: %w", err)
	}
	found.changed = renamed > 0
	return *found, nil
}

// currentShadow returns the external member that stands for a member of the other space, for a job that found all of them
// as they are to be (shadowsStale) and took no lock of the space: errShadowChanged where that is true no more.
func currentShadow(ctx context.Context, scope *tenant.Scope, peerSpaceID uuid.UUID, peerSpaceName string, source memberSource) (shadow, error) {
	found, err := findShadow(ctx, scope.Queries, scope.Space.ID, peerSpaceID, source.id)
	if err != nil {
		return shadow{}, err
	}
	if found.stale(source, peerSpaceName, false) {
		return shadow{}, errShadowChanged
	}
	return *found, nil
}

// shadowsStale reports whether any of the sources has no external member here yet, or one that would change: then the
// job takes the lock of the space before anything else, as external members change only under it (AGENTS.md).
func shadowsStale(ctx context.Context, queries *dbgen.Queries, spaceID, peerSpaceID uuid.UUID, peerSpaceName string, sources []memberSource, join bool) (bool, error) {
	for _, source := range sources {
		found, err := findShadow(ctx, queries, spaceID, peerSpaceID, source.id)
		if err != nil {
			return false, err
		}
		if found.stale(source, peerSpaceName, join) {
			return true, nil
		}
	}
	return false, nil
}

// forgetStandIn makes a stand-in forget the person it stood for, whose account is gone: no name, no picture, no account
// ID, as a removed member (docs/specification.md 3.1). The caller holds the lock of the space.
func forgetStandIn(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) error {
	if err := scope.Queries.ForgetExternalMember(ctx, dbgen.ForgetExternalMemberParams{SpaceID: scope.Space.ID, ID: memberID}); err != nil {
		return fmt.Errorf("forget stand-in: %w", err)
	}
	if err := scope.Queries.ForgetExternalAccount(ctx, dbgen.ForgetExternalAccountParams{SpaceID: scope.Space.ID, MemberID: memberID}); err != nil {
		return fmt.Errorf("forget the account of the stand-in: %w", err)
	}
	if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: scope.Space.ID, MemberID: memberID}); err != nil {
		return fmt.Errorf("remove the picture of the stand-in: %w", err)
	}
	return nil
}

// memberShown tells the space that one of its members goes by another name or picture: as a person's new name does.
func memberShown(ctx context.Context, scope *tenant.Scope, memberID uuid.UUID) error {
	scope.Emit(events.ToSpace(scope.Space.ID), openapi.MemberUpdatedEvent{Type: openapi.MemberUpdated, SpaceId: scope.Space.ID, MemberId: memberID})
	return ShowGuestsMember(ctx, scope.Queries, scope.Outbox, scope.Space.ID, memberID, false)
}

// peerLink returns the link of the other side of a shared conversation: errNotLinked while it is not there, nil when
// it has ended or links to something else.
func peerLink(ctx context.Context, scope *tenant.Scope, link dbgen.SharedConversation) (*dbgen.SharedConversation, error) {
	other, err := scope.Queries.GetSharedConversation(ctx, dbgen.GetSharedConversationParams{SpaceID: scope.Space.ID, ConversationID: link.PeerConversationID})
	if isNoRows(err) {
		return nil, errNotLinked
	}
	if err != nil {
		return nil, fmt.Errorf("load the other side's link: %w", err)
	}
	if other.EndedAt != nil || other.PeerSpaceID != link.SpaceID || other.PeerConversationID != link.ConversationID {
		return nil, nil
	}
	return &other, nil
}

// linksBack reports whether link, the active link of a conversation here, links to the conversation of peer, the link
// of the other side: false for none.
func linksBack(link *dbgen.SharedConversation, peer dbgen.SharedConversation) bool {
	return link != nil && link.PeerSpaceID == peer.SpaceID && link.PeerConversationID == peer.ConversationID
}

// waitForPeer turns the other side not being linked yet into a pause, for as long as it is worth waiting.
func waitForPeer(ctx context.Context, err error, link dbgen.SharedConversation, now time.Time) error {
	if !errors.Is(err, errNotLinked) {
		return err
	}
	if now.Sub(link.CreatedAt) > sharedPatience {
		// Its end reaches this side as a job of its own; that it never linked is worth a look all the same.
		slog.WarnContext(ctx, "shared conversation: the other side did not link in time, the copy is given up",
			"spaceId", link.SpaceID, "conversationId", link.ConversationID, "peerSpaceId", link.PeerSpaceID)
		return nil
	}
	return river.JobSnooze(sharedSnooze)
}

// SharedStartArgs links the channel a space shared to the copy the other space created by accepting the invitation
// (AcceptChannelInvitation). It runs in the space that shared the channel.
type SharedStartArgs struct {
	SpaceID            uuid.UUID `json:"spaceId"`
	ConversationID     uuid.UUID `json:"conversationId"`
	PeerSpaceID        uuid.UUID `json:"peerSpaceId"`
	PeerConversationID uuid.UUID `json:"peerConversationId"`
	PeerSpaceName      string    `json:"peerSpaceName"`
}

func (SharedStartArgs) Kind() string { return "shared_start" }

type SharedStartWorker struct {
	river.WorkerDefaults[SharedStartArgs]
	service *Service
}

func NewSharedStartWorker(service *Service) *SharedStartWorker {
	return &SharedStartWorker{service: service}
}

func (w *SharedStartWorker) Work(ctx context.Context, job *river.Job[SharedStartArgs]) error {
	args := job.Args
	refused := false
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		refused = false
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if isNoRows(err) {
			refused = true
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock shared channel: %w", err)
		}
		// Between the invitation and its acceptance the channel may have been archived, made the main channel, restricted
		// to certain people who may post or shared with somebody else, or the space deleted: the other side's copy is then
		// linked to nothing.
		if scope.Space.DeletedAt != nil || !isChannel(conversation) || conversation.IsMain || conversation.ArchivedAt != nil || conversation.PostingRestricted {
			refused = true
			return nil
		}
		existing, err := activeLink(ctx, scope.Queries, args.SpaceID, args.ConversationID)
		if err != nil {
			return err
		}
		if existing != nil {
			refused = existing.PeerSpaceID != args.PeerSpaceID || existing.PeerConversationID != args.PeerConversationID
			return nil
		}
		_, err = scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
			SpaceID: args.SpaceID, ConversationID: args.ConversationID, PeerSpaceID: args.PeerSpaceID,
			PeerConversationID: args.PeerConversationID, PeerSpaceName: args.PeerSpaceName, Origin: true,
		})
		if err != nil {
			return fmt.Errorf("link shared channel: %w", err)
		}
		if _, err := scope.Queries.RevokeOpenChannelInvitations(ctx, dbgen.RevokeOpenChannelInvitationsParams{SpaceID: args.SpaceID, ConversationID: args.ConversationID}); err != nil {
			return fmt.Errorf("revoke open invitations of channel: %w", err)
		}
		err = audit.Record(ctx, scope.Queries, args.SpaceID, audit.Event{
			Action: audit.ChannelShared, TargetType: audit.TargetConversation, Target: args.ConversationID,
			Data: map[string]any{"space": args.PeerSpaceName},
		})
		if err != nil {
			return err
		}
		if err := conversationChanged(ctx, scope.Queries, scope.Outbox, conversation, false); err != nil {
			return err
		}
		return w.service.sharedMembersChanged(ctx, scope.Tx, scope.Queries, args.SpaceID, args.ConversationID)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		refused, err = true, nil
	}
	if err != nil {
		return err
	}
	if refused {
		return w.service.endFromPeer(ctx, SharedEndArgs{
			SpaceID: args.PeerSpaceID, ConversationID: args.PeerConversationID, PeerSpaceID: args.SpaceID, PeerConversationID: args.ConversationID,
		})
	}
	// The copy's side may have ended before this side was linked: its end found nothing here to end then. Looked at
	// after this side's link is committed, an end that comes later finds it, and one that came before is seen here.
	ended, err := w.service.peerEnded(ctx, args.PeerSpaceID, args.PeerConversationID, args.SpaceID, args.ConversationID)
	if err != nil || !ended {
		return err
	}
	return w.service.endFromPeer(ctx, SharedEndArgs{
		SpaceID: args.SpaceID, ConversationID: args.ConversationID, PeerSpaceID: args.PeerSpaceID, PeerConversationID: args.PeerConversationID,
	})
}

// peerEnded reports whether the other side of a link no longer links back: ended, or gone with its space.
func (s *Service) peerEnded(ctx context.Context, peerSpaceID, peerConversationID, spaceID, conversationID uuid.UUID) (bool, error) {
	ended := false
	err := s.tenants.InSpaceAsSystem(ctx, peerSpaceID, func(scope *tenant.Scope) error {
		link, err := activeLink(ctx, scope.Queries, peerSpaceID, peerConversationID)
		if err != nil {
			return err
		}
		ended = link == nil || link.PeerSpaceID != spaceID || link.PeerConversationID != conversationID
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return true, nil
	}
	return ended, err
}

// SharedEndArgs ends the link of a conversation whose other side has ended. It runs in the space whose side is still
// linked.
type SharedEndArgs struct {
	SpaceID            uuid.UUID `json:"spaceId"`
	ConversationID     uuid.UUID `json:"conversationId"`
	PeerSpaceID        uuid.UUID `json:"peerSpaceId"`
	PeerConversationID uuid.UUID `json:"peerConversationId"`
}

func (SharedEndArgs) Kind() string { return "shared_end" }

type SharedEndWorker struct {
	river.WorkerDefaults[SharedEndArgs]
	service *Service
}

func NewSharedEndWorker(service *Service) *SharedEndWorker {
	return &SharedEndWorker{service: service}
}

func (w *SharedEndWorker) Work(ctx context.Context, job *river.Job[SharedEndArgs]) error {
	return w.service.endFromPeer(ctx, job.Args)
}

// endFromPeer ends this side of a link because the other side has ended it, or never linked its own.
func (s *Service) endFromPeer(ctx context.Context, args SharedEndArgs) error {
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := lockEnding(ctx, scope.Queries, args.SpaceID, []uuid.UUID{args.ConversationID}, false); err != nil {
			return err
		}
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock shared conversation: %w", err)
		}
		link, err := activeLink(ctx, scope.Queries, args.SpaceID, args.ConversationID)
		if err != nil || link == nil {
			return err
		}
		if link.PeerSpaceID != args.PeerSpaceID || link.PeerConversationID != args.PeerConversationID {
			return nil
		}
		return s.endLink(ctx, scope.Tx, scope.Queries, scope.Outbox, conversation, *link, uuid.Nil, endedThere)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// SharedMembersArgs has the other space's copy of a shared conversation show who belongs to it here: the external
// members there follow. Seq is the count of the change that queued the job (CountMembersChange).
type SharedMembersArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	ConversationID uuid.UUID `json:"conversationId"`
	Seq            int64     `json:"seq"`
}

func (SharedMembersArgs) Kind() string { return "shared_members" }

type SharedMembersWorker struct {
	river.WorkerDefaults[SharedMembersArgs]
	service *Service
}

func NewSharedMembersWorker(service *Service) *SharedMembersWorker {
	return &SharedMembersWorker{service: service}
}

// Timeout bounds a run: a conversation of many members brings many stand-ins and their pictures.
func (w *SharedMembersWorker) Timeout(*river.Job[SharedMembersArgs]) time.Duration {
	return sharedMembersTimeout
}

const sharedMembersTimeout = 5 * time.Minute

// pictureCopy is a picture of a member here that the external member there is to show.
type pictureCopy struct {
	source   uuid.UUID
	shadow   uuid.UUID
	avatarID *uuid.UUID
}

func (w *SharedMembersWorker) Work(ctx context.Context, job *river.Job[SharedMembersArgs]) error {
	args := job.Args
	s := w.service
	var link *dbgen.SharedConversation
	var sources []memberSource
	var spaceName string
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		sources, spaceName = nil, ""
		var err error
		if link, err = activeLink(ctx, scope.Queries, args.SpaceID, args.ConversationID); err != nil || link == nil {
			return err
		}
		spaceName = scope.Space.Name
		rows, err := scope.Queries.ListSharedMemberSources(ctx, dbgen.ListSharedMemberSourcesParams{
			SpaceID: args.SpaceID, ConversationID: args.ConversationID, MaxRows: maxSharedMembers,
		})
		if err != nil {
			return fmt.Errorf("list members of shared conversation: %w", err)
		}
		for _, row := range rows {
			sources = append(sources, memberSource{id: row.ID, kind: row.Kind, accountID: row.AccountID, name: row.Name, avatarID: row.AvatarID})
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && link == nil) {
		return nil
	}
	if err != nil {
		return err
	}
	var pictures []pictureCopy
	err = s.tenants.InSpaceAsSystem(ctx, link.PeerSpaceID, func(scope *tenant.Scope) error {
		pictures = nil
		other, err := peerLink(ctx, scope, *link)
		if err != nil || other == nil {
			return err
		}
		// Who belongs to a conversation changes under the lock of the space, and so do its members.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: scope.Space.ID, ID: other.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock copy of shared conversation: %w", err)
		}
		if err := scope.Queries.RenamePeerSpace(ctx, dbgen.RenamePeerSpaceParams{SpaceID: scope.Space.ID, ConversationID: conversation.ID, Name: spaceName}); err != nil {
			return fmt.Errorf("note the name of the other space: %w", err)
		}
		applied, err := scope.Queries.ApplyPeerMembers(ctx, dbgen.ApplyPeerMembersParams{SpaceID: scope.Space.ID, ConversationID: conversation.ID, Seq: args.Seq})
		if err != nil {
			return fmt.Errorf("note copy of members: %w", err)
		}
		if applied == 0 {
			// A copy of a later change has been here already, or the link has ended meanwhile.
			return nil
		}
		if err := markGone(ctx, scope.Queries, sources); err != nil {
			return err
		}
		// Somebody who is a member of the space that shared the channel takes part there as that member, not as a
		// stand-in of the other space, and the other space's copy lets go of them (3.27): one who joined this space
		// while the copy took them in.
		var own map[uuid.UUID]dbgen.ListMembershipsOfAccountsRow
		if other.Origin {
			if own, err = membershipsOf(ctx, scope.Queries, scope.Space.ID, sources); err != nil {
				return err
			}
		}
		wanted := make([]uuid.UUID, 0, len(sources))
		moved, ownCame := false, false
		for _, source := range sources {
			if member, ok := own[accountOf(source)]; ok {
				added, err := addMember(ctx, scope.Queries, &conversation, member.ID)
				if err != nil {
					return err
				}
				if added {
					moved, ownCame = true, true
					conversationsChanged(scope.Outbox, scope.Space.ID, member.ID)
					membersMoved(scope.Outbox, scope.Space.ID, conversation.ID, member.ID, tenant.MemberJoined, member.ID)
				}
				leave := SharedLeaveArgs{SpaceID: args.SpaceID, ConversationID: args.ConversationID, MemberID: source.id}
				if _, err := s.jobs.InsertTx(ctx, scope.Tx, leave, nil); err != nil {
					return fmt.Errorf("queue leaving the other side: %w", err)
				}
				continue
			}
			found, err := ensureShadow(ctx, scope, args.SpaceID, spaceName, source, true)
			if err != nil {
				return err
			}
			if found.changed {
				if err := memberShown(ctx, scope, found.id); err != nil {
					return err
				}
			}
			if found.forgotten {
				// Gone with their account: the author of what they wrote, in no conversation.
				continue
			}
			wanted = append(wanted, found.id)
			if !sameID(found.avatarID, source.avatarID) {
				pictures = append(pictures, pictureCopy{source: source.id, shadow: found.id, avatarID: source.avatarID})
			}
		}
		current, err := scope.Queries.ListExternalMembersInConversation(ctx, dbgen.ListExternalMembersInConversationParams{
			SpaceID: scope.Space.ID, ConversationID: conversation.ID, PeerSpaceID: args.SpaceID,
		})
		if err != nil {
			return fmt.Errorf("list external members of conversation: %w", err)
		}
		// The bots of the conversation hear of each who comes and goes, a stand-in like anybody (3.26): as nobody of
		// this space brings them, they come and go by themselves.
		for _, memberID := range wanted {
			added, err := addMember(ctx, scope.Queries, &conversation, memberID)
			if err != nil {
				return err
			}
			if added {
				moved = true
				membersMoved(scope.Outbox, scope.Space.ID, conversation.ID, memberID, tenant.MemberJoined, memberID)
			}
		}
		for _, row := range current {
			if slices.Contains(wanted, row.MemberID) {
				continue
			}
			removed, err := scope.Queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{
				SpaceID: scope.Space.ID, ConversationID: conversation.ID, MemberID: row.MemberID,
			})
			if err != nil {
				return fmt.Errorf("take external member out of conversation: %w", err)
			}
			if removed > 0 {
				if err := countMembers(ctx, scope.Queries, &conversation, -1); err != nil {
					return err
				}
				moved = true
				membersMoved(scope.Outbox, scope.Space.ID, conversation.ID, row.MemberID, tenant.MemberLeft, row.MemberID)
			}
		}
		if err := scope.Queries.RemoveUnsharedExternalMembers(ctx, dbgen.RemoveUnsharedExternalMembersParams{SpaceID: scope.Space.ID, PeerSpaceID: args.SpaceID}); err != nil {
			return fmt.Errorf("mark the other space's people as gone: %w", err)
		}
		if ownCame {
			// One of this space's own came: the other side shows them as a stand-in of this space.
			if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, scope.Space.ID, conversation.ID); err != nil {
				return err
			}
		}
		if moved {
			conversationMembersChanged(scope.Outbox, conversation)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err := waitForPeer(ctx, err, *link, s.now()); err != nil {
		return err
	}
	return s.copyPictures(ctx, args.SpaceID, link.PeerSpaceID, pictures)
}

// membershipsOf returns which of the sources' accounts are members of this space themselves, by account.
func membershipsOf(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, sources []memberSource) (map[uuid.UUID]dbgen.ListMembershipsOfAccountsRow, error) {
	accounts := make([]uuid.UUID, 0, len(sources))
	for _, source := range sources {
		if source.accountID != nil {
			accounts = append(accounts, *source.accountID)
		}
	}
	if len(accounts) == 0 {
		return nil, nil
	}
	rows, err := queries.ListMembershipsOfAccounts(ctx, dbgen.ListMembershipsOfAccountsParams{SpaceID: spaceID, AccountIds: accounts})
	if err != nil {
		return nil, fmt.Errorf("look for members among the other space's people: %w", err)
	}
	own := make(map[uuid.UUID]dbgen.ListMembershipsOfAccountsRow, len(rows))
	for _, row := range rows {
		own[row.AccountID] = row
	}
	return own, nil
}

// accountOf is the account of a member, uuid.Nil for one without (a bot).
func accountOf(source memberSource) uuid.UUID {
	if source.accountID == nil {
		return uuid.Nil
	}
	return *source.accountID
}

func sameID(a, b *uuid.UUID) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

// copyPictures gives external members of the other space the pictures their members show here, or takes them away.
// A picture keeps its ID, so that a copy that is current is not made again.
func (s *Service) copyPictures(ctx context.Context, spaceID, peerSpaceID uuid.UUID, pictures []pictureCopy) error {
	if len(pictures) == 0 {
		return nil
	}
	var images map[uuid.UUID]dbgen.GetMemberAvatarRow
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		images = make(map[uuid.UUID]dbgen.GetMemberAvatarRow, len(pictures))
		for _, picture := range pictures {
			if picture.avatarID == nil {
				continue
			}
			image, err := scope.Queries.GetMemberAvatar(ctx, dbgen.GetMemberAvatarParams{SpaceID: spaceID, MemberID: picture.source})
			if isNoRows(err) {
				continue
			}
			if err != nil {
				return fmt.Errorf("load picture of member: %w", err)
			}
			images[picture.source] = image
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	err = s.tenants.InSpaceAsSystem(ctx, peerSpaceID, func(scope *tenant.Scope) error {
		// Several members change: under the lock of the space (AGENTS.md), which the forget job holds as well, so that a
		// stand-in forgotten since the pictures were read gets none back.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// In the order of the external members' IDs, in which every transaction locks their rows.
		for _, picture := range slices.SortedFunc(slices.Values(pictures), func(a, b pictureCopy) int { return compareIDs(a.shadow, b.shadow) }) {
			forgotten, err := scope.Queries.StandInForgotten(ctx, dbgen.StandInForgottenParams{SpaceID: peerSpaceID, MemberID: picture.shadow})
			if isNoRows(err) || (err == nil && forgotten) {
				continue
			}
			if err != nil {
				return fmt.Errorf("look up stand-in: %w", err)
			}
			image, found := images[picture.source]
			noted := dbgen.NoteMemberAvatarParams{SpaceID: peerSpaceID, ID: picture.shadow}
			if found {
				noted.AvatarID = &image.ID
			}
			if err := scope.Queries.NoteMemberAvatar(ctx, noted); err != nil {
				return fmt.Errorf("note picture of external member: %w", err)
			}
			if !found {
				if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: peerSpaceID, MemberID: picture.shadow}); err != nil {
					return fmt.Errorf("remove picture of external member: %w", err)
				}
			} else {
				err := scope.Queries.SetMemberAvatar(ctx, dbgen.SetMemberAvatarParams{
					SpaceID: peerSpaceID, MemberID: picture.shadow, ID: image.ID, MediaType: image.MediaType, Data: image.Data,
				})
				if err != nil {
					return fmt.Errorf("store picture of external member: %w", err)
				}
			}
			if err := memberShown(ctx, scope, picture.shadow); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// SharedMemberShownArgs has the copies of the shared conversations of a member show the member's new name or picture.
// An account queues it for each space it is a member of when its own name or picture changes: the transaction of
// that change sees no space.
type SharedMemberShownArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	MemberID uuid.UUID `json:"memberId"`
}

func (SharedMemberShownArgs) Kind() string { return "shared_member_shown" }

type SharedMemberShownWorker struct {
	river.WorkerDefaults[SharedMemberShownArgs]
	service *Service
}

func NewSharedMemberShownWorker(service *Service) *SharedMemberShownWorker {
	return &SharedMemberShownWorker{service: service}
}

func (w *SharedMemberShownWorker) Work(ctx context.Context, job *river.Job[SharedMemberShownArgs]) error {
	err := w.service.tenants.InSpaceAsSystem(ctx, job.Args.SpaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		return w.service.SharedMemberShown(ctx, scope.Tx, scope.Queries, job.Args.SpaceID, job.Args.MemberID)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// SharedMessageArgs has the other space copy a message of a shared conversation as it is now: its text, whether it
// is deleted, its files and the reactions of this space's people. Root is set for the root of a reply the other space
// does not have: it is copied although it was written before the connection began.
type SharedMessageArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MessageID uuid.UUID `json:"messageId"`
	Root      bool      `json:"root,omitempty"`
}

func (SharedMessageArgs) Kind() string { return "shared_message" }

type SharedMessageWorker struct {
	river.WorkerDefaults[SharedMessageArgs]
	service *Service
}

func NewSharedMessageWorker(service *Service) *SharedMessageWorker {
	return &SharedMessageWorker{service: service}
}

// sourceMessage is a message of a shared conversation as the space it is copied from holds it.
type sourceMessage struct {
	message dbgen.Message
	link    dbgen.SharedConversation
	// origin: the message was written in this space. Otherwise it is the copy of original, a message of the other
	// space.
	origin   bool
	original uuid.UUID
	author   memberSource
	// spaceName is the name of the space the message is copied from.
	spaceName string
	texts     tokenTexts
	// files are the released files of the message, removedFiles those it has lost.
	files        []dbgen.File
	removedFiles []uuid.UUID
	reactions    []dbgen.ListOwnReactionsRow
	reactors     map[uuid.UUID]memberSource
	// forward is what a message written here forwards, nil if nothing.
	forward *sourceForward
	// root is where the other space finds the root of a reply, nil for a message that is none.
	root *rootRef
}

// rootRef is the root of a reply as the other space is to find it: the copy of a root written here, or the original of a
// root that is a copy here.
type rootRef struct {
	id uuid.UUID
	// original is set for a root that is a copy here: the other space has it under this ID.
	original *uuid.UUID
	// message is the root as it is here, and author who wrote it, for a root written here: deleted, it is copied as the
	// placeholder that holds its thread, as it is here (storeDeletedRoot).
	message dbgen.Message
	author  memberSource
	// writer is the member of the other space who wrote a root that is a copy here.
	writer uuid.UUID
}

// deleted reports whether the root was written here and is deleted: the other space gets its placeholder.
func (r *rootRef) deleted() bool {
	return r != nil && r.original == nil && r.message.DeletedAt != nil
}

// goneFrom reports whether retention has taken the root from this conversation of the other space, or would not have let
// it stay (docs/specification.md 3.35): a reply that is younger gets a placeholder to stand under.
func (r *rootRef) goneFrom(conversation dbgen.Conversation) bool {
	return r != nil && expiredIn(conversation, r.message.CreatedAt)
}

// expiredIn reports whether retention has removed from a conversation what was said at that time: a copy of it does not
// come back, however the message changes in the other space.
func expiredIn(conversation dbgen.Conversation, saidAt time.Time) bool {
	return conversation.ExpiredBefore != nil && !saidAt.After(*conversation.ExpiredBefore)
}

func (w *SharedMessageWorker) Work(ctx context.Context, job *river.Job[SharedMessageArgs]) error {
	s := w.service
	args := job.Args
	source, found, err := s.readSourceMessage(ctx, args.SpaceID, args.MessageID)
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && !found) {
		return nil
	}
	if err != nil {
		return err
	}
	ctx = whileMirroring(ctx)
	err = s.tenants.InSpaceAsSystem(ctx, source.link.PeerSpaceID, func(scope *tenant.Scope) error {
		return s.applyMessage(ctx, scope, source, args.Root)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if errors.Is(err, errShadowChanged) {
		// Somebody it names was renamed while it waited for the conversation: what it read of them may be the older name.
		// It runs again at once, so that what was said after it does not get ahead of it.
		return river.JobSnooze(0)
	}
	if errors.Is(err, errRootMissing) {
		// The root comes first: one job copies it while the reply waits, and every run of the reply finds that job
		// instead of queueing another. A deleted root comes as its placeholder with the reply itself (storeDeletedRoot).
		if s.now().Sub(source.message.CreatedAt) > sharedPatience {
			slog.WarnContext(ctx, "shared conversation: the root of a reply was not copied in time, the reply is given up",
				"spaceId", args.SpaceID, "messageId", args.MessageID, "rootId", source.root.id)
			return nil
		}
		root := SharedMessageArgs{SpaceID: args.SpaceID, MessageID: source.root.id, Root: true}
		err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			_, err := s.jobs.InsertTx(ctx, scope.Tx, root, &river.InsertOpts{UniqueOpts: river.UniqueOpts{ByArgs: true, ByState: rootCopyStates}})
			return err
		})
		if err != nil {
			return fmt.Errorf("queue copy of root: %w", err)
		}
		return river.JobSnooze(sharedSnooze)
	}
	if err := waitForPeer(ctx, err, source.link, s.now()); err != nil || !source.origin {
		return err
	}
	return s.copyFiles(ctx, source)
}

// rootCopyStates are the states in which a job that copies the root of a reply counts as there: a running one does
// as well, as it copies the root it reads. A finished one does not; a reply that still waits asks again.
var rootCopyStates = []rivertype.JobState{ //nolint:gochecknoglobals
	rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRetryable, rivertype.JobStateRunning,
	rivertype.JobStateScheduled,
}

// Timeout bounds a run: its files are copied in the object store one after another.
func (w *SharedMessageWorker) Timeout(*river.Job[SharedMessageArgs]) time.Duration {
	return sharedMessageTimeout
}

// sharedMessageTimeout is how long one copy of a message may take: up to ten files and their thumbnails, each copied
// within the object store.
const sharedMessageTimeout = 10 * time.Minute

// readSourceMessage reads what the other space is to copy of a message. found is false for a message that is gone, no
// longer in a shared conversation, or the copy of a message of a third space.
func (s *Service) readSourceMessage(ctx context.Context, spaceID, messageID uuid.UUID) (sourceMessage, bool, error) {
	var source sourceMessage
	var found bool
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		source, found = sourceMessage{}, false
		message, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: messageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		if message.ExpiredAt != nil && (message.DeletedAt == nil || !message.DeletedAt.Before(*message.ExpiredAt)) {
			// Its period was over here; the other space keeps its copy as long as its own period says. What somebody had
			// deleted before is deleted there as well.
			return nil
		}
		link, err := activeLink(ctx, scope.Queries, spaceID, message.ConversationID)
		if err != nil || link == nil {
			return err
		}
		author, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: spaceID, ID: message.AuthorID})
		if err != nil {
			return fmt.Errorf("load author: %w", err)
		}
		source = sourceMessage{message: message, link: *link, author: sourceOf(author), spaceName: scope.Space.Name, origin: true}
		// Whether the message was written here is in the record of its copy, not in its author: a stand-in may have
		// become a member since.
		copied, err := scope.Queries.GetMessageCopy(ctx, dbgen.GetMessageCopyParams{SpaceID: spaceID, MessageID: message.ID})
		switch {
		case err == nil && copied.PeerSpaceID != link.PeerSpaceID:
			// A copy from a space this conversation was shared with before: nothing of the current other side.
			return nil
		case err == nil:
			source.origin, source.original = false, copied.OriginalID
		case !isNoRows(err):
			return fmt.Errorf("look up copy record of message: %w", err)
		}
		if source.origin && message.DeletedAt == nil {
			if source.texts, err = readTokenTexts(ctx, scope, *link, message); err != nil {
				return err
			}
			if source.forward, err = readSourceForward(ctx, scope, *link, message); err != nil {
				return err
			}
			files, err := scope.Queries.ListAttachments(ctx, dbgen.ListAttachmentsParams{SpaceID: spaceID, MessageIds: []uuid.UUID{message.ID}})
			if err != nil {
				return fmt.Errorf("load files of message: %w", err)
			}
			for _, file := range files {
				if file.Status == fileReleased {
					source.files = append(source.files, file)
				}
			}
			// What retention took from a forwarded message, the other space keeps, files included.
			if source.forward == nil || !source.forward.expired {
				if source.removedFiles, err = scope.Queries.ListRemovedAttachments(ctx, dbgen.ListRemovedAttachmentsParams{SpaceID: spaceID, MessageID: message.ID}); err != nil {
					return fmt.Errorf("load removed files of message: %w", err)
				}
			}
			if message.ThreadRootID != nil {
				source.root = &rootRef{id: *message.ThreadRootID}
				if source.root.message, err = scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: *message.ThreadRootID}); err != nil {
					return fmt.Errorf("load root: %w", err)
				}
				root, err := scope.Queries.GetMessageCopy(ctx, dbgen.GetMessageCopyParams{SpaceID: spaceID, MessageID: *message.ThreadRootID})
				switch {
				case err == nil && root.PeerSpaceID != link.PeerSpaceID:
					// The root came from a space this conversation was shared with before: the other side has no place
					// for the reply.
					return nil
				case err == nil:
					source.root.original = &root.OriginalID
					writers, err := scope.Queries.ListExternalMembersOf(ctx, dbgen.ListExternalMembersOfParams{SpaceID: spaceID, MemberIds: []uuid.UUID{source.root.message.AuthorID}})
					if err != nil {
						return fmt.Errorf("load who wrote the root: %w", err)
					}
					if len(writers) > 0 {
						source.root.writer = writers[0].PeerMemberID
					}
				case !isNoRows(err):
					return fmt.Errorf("look up copy record of root: %w", err)
				default:
					author, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: spaceID, ID: source.root.message.AuthorID})
					if err != nil {
						return fmt.Errorf("load author of root: %w", err)
					}
					source.root.author = sourceOf(author)
				}
			}
		}
		if source.reactions, err = scope.Queries.ListOwnReactions(ctx, dbgen.ListOwnReactionsParams{SpaceID: spaceID, MessageID: message.ID}); err != nil {
			return fmt.Errorf("load reactions of message: %w", err)
		}
		source.reactors = map[uuid.UUID]memberSource{}
		for _, reaction := range source.reactions {
			if _, known := source.reactors[reaction.MemberID]; known {
				continue
			}
			reactor, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: spaceID, ID: reaction.MemberID})
			if err != nil {
				return fmt.Errorf("load who reacted: %w", err)
			}
			source.reactors[reaction.MemberID] = sourceOf(reactor)
		}
		found = true
		return nil
	})
	return source, found, err
}

// counterpart returns the message of this space that stands for the source's message: the copy of a message written
// there, or the original of one that is a copy there. ok is false while there is none, also where a tombstone says
// that the original was deleted before it was copied (copyState).
func counterpart(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, source sourceMessage, lock bool) (dbgen.Message, bool, error) {
	id := source.original
	if source.origin {
		copied, tombstone, err := copyState(ctx, scope, conversationID, source.message.ID)
		if err != nil || tombstone || copied == uuid.Nil {
			return dbgen.Message{}, false, err
		}
		id = copied
	}
	var message dbgen.Message
	var err error
	if lock {
		message, err = scope.Queries.LockMessageAnywhere(ctx, dbgen.LockMessageAnywhereParams{SpaceID: scope.Space.ID, ID: id})
	} else {
		message, err = scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: scope.Space.ID, ID: id})
	}
	if isNoRows(err) || (err == nil && message.ConversationID != conversationID) {
		return dbgen.Message{}, false, nil
	}
	if err != nil {
		return dbgen.Message{}, false, fmt.Errorf("load counterpart of message: %w", err)
	}
	return message, true, nil
}

// copyState returns the copy of a message of the other space in a conversation here, uuid.Nil while there is none, and
// whether there is a tombstone instead: the original was deleted before it was copied (CreateMessageTombstone).
func copyState(ctx context.Context, scope *tenant.Scope, conversationID, originalID uuid.UUID) (uuid.UUID, bool, error) {
	copied, err := scope.Queries.GetCopyOfOriginal(ctx, dbgen.GetCopyOfOriginalParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, OriginalID: originalID,
	})
	if isNoRows(err) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("look up copy of message: %w", err)
	}
	if copied == nil {
		return uuid.Nil, true, nil
	}
	return *copied, false, nil
}

// applyMessage makes the other space's side of a message match the source: the copy of a message written in the
// source space, or the reactions of the source space's people on a message the other space wrote.
func (s *Service) applyMessage(ctx context.Context, scope *tenant.Scope, source sourceMessage, asRoot bool) error {
	spaceID := scope.Space.ID
	if !source.origin && source.message.DeletedAt != nil {
		// A copy deleted by whoever manages its space stays deleted there; the original keeps what the other side's
		// people did with it until then.
		return nil
	}
	other, err := peerLink(ctx, scope, source.link)
	if err != nil || other == nil {
		return err
	}
	// Read without the lock, which comes behind that of the space; what retention does meanwhile shows under it.
	before, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: spaceID, ID: other.ConversationID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load copy of shared conversation: %w", err)
	}
	needed := make([]memberSource, 0, len(source.reactors)+2)
	if source.origin {
		needed = append(needed, source.author)
		if source.root.deleted() || (source.root != nil && source.root.original == nil && source.root.goneFrom(before)) {
			// A deleted root the other space may lack comes as its placeholder, by its author (storeDeletedRoot).
			needed = append(needed, source.root.author)
		}
	}
	for _, reactor := range source.reactors {
		needed = append(needed, reactor)
	}
	// In the order of their IDs, whatever order the reactions came in.
	slices.SortFunc(needed, func(a, b memberSource) int { return slices.Compare(a.id[:], b.id[:]) })
	needed = slices.CompactFunc(needed, func(a, b memberSource) bool { return a.id == b.id })
	if err := markGone(ctx, scope.Queries, needed); err != nil {
		return err
	}
	stale, err := shadowsStale(ctx, scope.Queries, spaceID, source.link.SpaceID, source.spaceName, needed, false)
	if err != nil {
		return err
	}
	if stale {
		// External members change only under the lock of the space, which comes before the conversation in the order of
		// locks.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
	}
	conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: other.ConversationID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock copy of shared conversation: %w", err)
	}
	// Ending a link holds the lock of its conversation (endLink): one that ended after the job read the source gets no
	// more copies.
	if current, err := activeLink(ctx, scope.Queries, spaceID, conversation.ID); err != nil || !linksBack(current, source.link) {
		return err
	}
	// The name of the other space as it is now (3.27), on this conversation's link, under its lock.
	if err := scope.Queries.RenamePeerSpace(ctx, dbgen.RenamePeerSpaceParams{SpaceID: spaceID, ConversationID: conversation.ID, Name: source.spaceName}); err != nil {
		return fmt.Errorf("note the name of the other space: %w", err)
	}
	message, exists, err := counterpart(ctx, scope, conversation.ID, source, true)
	if err != nil {
		return err
	}
	if !exists && !source.origin {
		// The original is gone here; the reactions of the other side have nothing to go on.
		return nil
	}
	// A copy that a later revision of the same message has reached already stays as it is. A conversation shared anew
	// has new copies, whose revisions count from the start: only those of the same message compare.
	if exists && message.PeerRevision != nil && sameID(message.PeerMessageID, &source.message.ID) && *message.PeerRevision >= source.message.Revision {
		return nil
	}
	shadows := make(map[uuid.UUID]uuid.UUID, len(needed))
	for _, member := range needed {
		var found shadow
		if stale {
			found, err = ensureShadow(ctx, scope, source.link.SpaceID, source.spaceName, member, false)
		} else {
			found, err = currentShadow(ctx, scope, source.link.SpaceID, source.spaceName, member)
		}
		if err != nil {
			return err
		}
		shadows[member.id] = found.id
		if found.changed {
			if err := memberShown(ctx, scope, found.id); err != nil {
				return err
			}
		}
	}
	var standIns map[uuid.UUID]uuid.UUID
	if source.origin {
		if standIns, err = resolveStandIns(ctx, scope, source.link.SpaceID, source.texts); err != nil {
			return err
		}
	}
	emitted := false
	if source.origin {
		switch {
		case !exists:
			if expiredIn(conversation, source.message.CreatedAt) {
				// Its period was over here: it does not come back.
				return nil
			}
			_, tombstone, err := copyState(ctx, scope, conversation.ID, source.message.ID)
			if err != nil {
				return err
			}
			if source.message.DeletedAt != nil {
				// Deleted before it was copied: a job that read it earlier does not copy it after this one.
				if tombstone {
					return nil
				}
				err := scope.Queries.CreateMessageTombstone(ctx, dbgen.CreateMessageTombstoneParams{
					SpaceID: spaceID, ConversationID: conversation.ID, OriginalID: source.message.ID, PeerSpaceID: source.link.SpaceID,
				})
				if err != nil {
					return fmt.Errorf("note deletion of message not copied: %w", err)
				}
				return nil
			}
			earlier := source.message.CreatedAt.Before(source.link.CreatedAt)
			if tombstone || (earlier && !asRoot) {
				// Nothing to copy: deleted since this job read it, or said before the connection began and needed by no
				// reply.
				return nil
			}
			var rootAuthor uuid.UUID
			if source.root != nil && source.root.original == nil {
				rootAuthor = shadows[source.root.author.id]
				if rootAuthor == uuid.Nil && source.root.goneFrom(conversation) {
					// Retention came by while this job waited: it starts over with the author of the root.
					return errShadowChanged
				}
			}
			stored := false
			if message, stored, err = s.storeCopy(ctx, scope, conversation, source, shadows[source.author.id], rootAuthor, standIns); err != nil || !stored {
				return err
			}
			emitted = true
		case message.DeletedAt != nil:
			// Deleted here, by its author's space or by whoever manages this one: it stays deleted.
			return nil
		case source.message.DeletedAt != nil:
			deleted, pin, err := s.erase(ctx, scope, message.ID)
			if err != nil {
				return err
			}
			if err := s.announceErased(ctx, scope, deleted, pin, message.AuthorID); err != nil {
				return err
			}
			return setPeerRevision(ctx, scope, message.ID, source.message.ID, source.message.Revision)
		default:
			text := translateText(source.message.Body, source.texts, standIns)
			if text != message.Body {
				named, before := mentionsIn(text), mentionsIn(message.Body)
				if message, err = s.rewrite(ctx, scope, message.ID, text, source.message.Via, named, before); err != nil {
					return err
				}
				shown, err := s.show(ctx, scope, message)
				if err != nil {
					return err
				}
				if err := s.announceRewrite(ctx, scope, message, shown, named, before, message.AuthorID); err != nil {
					return err
				}
				emitted = true
			}
			if source.forward != nil {
				matched, err := s.matchForward(ctx, scope, message, *source.forward)
				if err != nil {
					return err
				}
				emitted = emitted || matched
			}
		}
	}
	if message.DeletedAt != nil {
		return nil
	}
	reactionsChanged, err := s.copyReactions(ctx, scope, message, source, shadows)
	if err != nil {
		return err
	}
	if reactionsChanged && !emitted {
		touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: message.ID})
		if err != nil {
			return fmt.Errorf("count change of message: %w", err)
		}
		shown, err := s.show(ctx, scope, touched)
		if err != nil {
			return err
		}
		if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{}); err != nil {
			return err
		}
	}
	return setPeerRevision(ctx, scope, message.ID, source.message.ID, source.message.Revision)
}

func setPeerRevision(ctx context.Context, scope *tenant.Scope, messageID, peerMessageID uuid.UUID, revision int32) error {
	params := dbgen.SetPeerRevisionParams{SpaceID: scope.Space.ID, ID: messageID, PeerMessageID: peerMessageID, PeerRevision: revision}
	if _, err := scope.Queries.SetPeerRevision(ctx, params); err != nil {
		return fmt.Errorf("note copied revision: %w", err)
	}
	return nil
}

// copiedRoot returns the message here that a copied reply goes under, errRootMissing while the root's copy has not
// arrived, and ok false for a root that will never be here.
func copiedRoot(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, root rootRef) (uuid.UUID, bool, error) {
	if root.original != nil {
		found, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: scope.Space.ID, ID: *root.original})
		if isNoRows(err) || (err == nil && found.ConversationID != conversationID) {
			return uuid.Nil, false, nil
		}
		if err != nil {
			return uuid.Nil, false, fmt.Errorf("load original of root: %w", err)
		}
		return found.ID, true, nil
	}
	copied, _, err := copyState(ctx, scope, conversationID, root.id)
	if err != nil {
		return uuid.Nil, false, err
	}
	if copied == uuid.Nil {
		return uuid.Nil, false, errRootMissing
	}
	return copied, true, nil
}

// storeCopy stores the copy of a message of the other space, as its external member wrote it here: with an ID of its
// own, the client ID, time, label and application of the original, and the next sequence number of this conversation, of its
// thread, or of both. It reports whether there was a place for it: a reply whose root is not in this conversation, or is a reply
// itself, has none (noteCopiedReply).
// The caller holds the lock of the conversation.
func (s *Service) storeCopy(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, source sourceMessage, author, rootAuthor uuid.UUID, standIns map[uuid.UUID]uuid.UUID) (dbgen.Message, bool, error) {
	spaceID := scope.Space.ID
	original := source.message
	text := translateText(original.Body, source.texts, standIns)
	named := mentionsIn(text)
	var root *dbgen.Message
	var rootID *uuid.UUID
	var seq int64
	var conversationSeq *int64
	if source.root != nil {
		id, ok, err := copiedRoot(ctx, scope, conversation.ID, *source.root)
		switch {
		case errors.Is(err, errRootMissing) && (source.root.deleted() || source.root.goneFrom(conversation)):
			// The root was deleted there before it was copied, or its period is over here, and it holds a thread: its
			// placeholder comes first.
			if id, err = s.storeDeletedRoot(ctx, scope, conversation, source, rootAuthor); err != nil {
				return dbgen.Message{}, false, err
			}
			ok = true
		case err == nil && !ok && source.root.writer != uuid.Nil && source.root.goneFrom(conversation):
			// The root was written here, and its period is over: the thread goes on there, and so it does here.
			if id, err = s.restoreRoot(ctx, scope, conversation, *source.root); err != nil {
				return dbgen.Message{}, false, err
			}
			ok = true
		}
		if err != nil || !ok {
			return dbgen.Message{}, false, err
		}
		if root, err = s.noteCopiedReply(ctx, scope, conversation.ID, id, author); err != nil {
			if isNotFound(err) {
				// The root is not in this conversation, or is a reply itself: the reply has nowhere to go.
				return dbgen.Message{}, false, nil
			}
			return dbgen.Message{}, false, err
		}
		rootID, seq = &id, root.LastReplySeq
		if original.ConversationSeq != nil {
			// There, it was also sent to the conversation: here as well.
			next, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversation.ID})
			if err != nil {
				return dbgen.Message{}, false, fmt.Errorf("assign sequence number: %w", err)
			}
			conversationSeq = &next
		}
	} else {
		next, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversation.ID})
		if err != nil {
			return dbgen.Message{}, false, fmt.Errorf("assign sequence number: %w", err)
		}
		seq = next
	}
	id, err := uuid.NewV7()
	if err != nil {
		return dbgen.Message{}, false, err
	}
	message, err := scope.Queries.CreateCopiedMessage(ctx, dbgen.CreateCopiedMessageParams{
		SpaceID: spaceID, ID: id, ConversationID: conversation.ID, Seq: seq, AuthorID: author, ClientID: original.ClientID,
		Body: text, Kind: original.Kind, ThreadRootID: rootID, LabelName: original.LabelName,
		LabelEmoji: original.LabelEmoji, Via: original.Via, CreatedAt: original.CreatedAt, PeerRevision: original.Revision,
		PeerMessageID: original.ID, ConversationSeq: conversationSeq, Priority: original.Priority,
	})
	if err != nil {
		return dbgen.Message{}, false, fmt.Errorf("store copy of message: %w", err)
	}
	err = scope.Queries.CreateMessageCopy(ctx, dbgen.CreateMessageCopyParams{
		SpaceID: spaceID, MessageID: message.ID, ConversationID: conversation.ID, PeerSpaceID: source.link.SpaceID, OriginalID: original.ID,
	})
	if err != nil {
		return message, false, fmt.Errorf("record copy of message: %w", err)
	}
	if err := recordMentions(ctx, scope, message, named, nil); err != nil {
		return message, false, err
	}
	var forwarded carriedText
	if source.forward != nil {
		if forwarded, err = storeForwardCopy(ctx, scope, message, *source.forward); err != nil {
			return message, false, err
		}
	}
	if err := s.notePreviews(ctx, scope, message, forwarded, true); err != nil {
		return message, false, err
	}
	if err := s.index(ctx, scope, message); err != nil {
		return message, false, err
	}
	// Whom the copy concerns here is worked out by the same job as for every message (docs/specification.md 3.14).
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, NotifyArgs{SpaceID: spaceID, MessageID: message.ID}, nil); err != nil {
		return message, false, fmt.Errorf("queue notifications: %w", err)
	}
	if root != nil {
		// As for a reply written here: whom it mentions follows the thread, and with the first reply whoever wrote the
		// root. Nobody here wrote it, so nobody reads it by writing it.
		others := slices.Clone(named.members)
		if root.ReplyCount == 1 && !slices.Contains(others, root.AuthorID) {
			others = append(others, root.AuthorID)
		}
		if err := s.follow(ctx, scope, root.ID, root.ConversationID, others, message.Seq-1); err != nil {
			return message, false, err
		}
	}
	shown, err := s.show(ctx, scope, message)
	if err != nil {
		return message, false, err
	}
	// The bots of this space hear of it as of every message, from the stand-in that wrote it (3.26).
	if err := s.emitMessage(ctx, scope, openapi.MessageCreated, shown, messageChange{occurred: tenant.MessageCreated, mentioned: named.members}); err != nil {
		return message, false, err
	}
	if root != nil {
		if err := s.threadMoved(ctx, scope, *root); err != nil {
			return message, false, err
		}
	}
	return message, true, nil
}

// noteCopiedReply makes room for the copy of a reply on its root, as noteReply does for a reply written here, but also
// on a root that is deleted here without answers: a deleted message starts no thread here (noteReply), but this thread
// began where the reply was written, and the root holds it here as its placeholder, however the copy came to be deleted
// and whichever job got here first. The caller holds the lock of the conversation.
func (s *Service) noteCopiedReply(ctx context.Context, scope *tenant.Scope, conversationID, rootID, author uuid.UUID) (*dbgen.Message, error) {
	root, err := lockMessage(ctx, scope, conversationID, rootID)
	if err != nil {
		return nil, err
	}
	if root.ThreadRootID != nil {
		return nil, apierror.NotFound()
	}
	counted, err := scope.Queries.NoteReply(ctx, dbgen.NoteReplyParams{SpaceID: scope.Space.ID, ID: rootID, AuthorID: author})
	if err != nil {
		return nil, fmt.Errorf("count answer: %w", err)
	}
	return &counted, nil
}

// storeDeletedRoot stores the placeholder of a root that was deleted before it was copied, for a reply that needs it:
// deleted, as it is there, with its time and author, at the end of the conversation like every root a reply brings
// along. It takes the place of the root's tombstone. The caller holds the lock of the conversation.
func (s *Service) storeDeletedRoot(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, source sourceMessage, author uuid.UUID) (uuid.UUID, error) {
	spaceID := scope.Space.ID
	original := source.root.message
	seq, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversation.ID})
	if err != nil {
		return uuid.Nil, fmt.Errorf("assign sequence number: %w", err)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return uuid.Nil, err
	}
	_, err = scope.Queries.CreateCopiedMessage(ctx, dbgen.CreateCopiedMessageParams{
		SpaceID: spaceID, ID: id, ConversationID: conversation.ID, Seq: seq, AuthorID: author, ClientID: original.ClientID,
		Body: "", Kind: original.Kind, LabelName: original.LabelName, LabelEmoji: original.LabelEmoji, CreatedAt: original.CreatedAt,
		PeerRevision: original.Revision, PeerMessageID: original.ID,
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("store placeholder of root: %w", err)
	}
	deleted, err := s.emptyPlaceholder(ctx, scope, id, source.root.goneFrom(conversation))
	if err != nil {
		return uuid.Nil, err
	}
	filled, err := scope.Queries.FillMessageTombstone(ctx, dbgen.FillMessageTombstoneParams{
		SpaceID: spaceID, ConversationID: conversation.ID, OriginalID: original.ID, MessageID: id,
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("record placeholder of root: %w", err)
	}
	if filled == 0 {
		err = scope.Queries.CreateMessageCopy(ctx, dbgen.CreateMessageCopyParams{
			SpaceID: spaceID, MessageID: id, ConversationID: conversation.ID, PeerSpaceID: source.link.SpaceID, OriginalID: original.ID,
		})
		if err != nil {
			return uuid.Nil, fmt.Errorf("record placeholder of root: %w", err)
		}
	}
	shown, err := s.show(ctx, scope, deleted)
	if err != nil {
		return uuid.Nil, err
	}
	// The bots of this space hear of the reply, not of a placeholder for something nobody here could read.
	if err := s.emitMessage(ctx, scope, openapi.MessageCreated, shown, messageChange{}); err != nil {
		return uuid.Nil, err
	}
	return id, nil
}

// restoreRoot stores the placeholder of a root written here that retention has removed, for a reply the other space has
// to it: under its own ID, by which the copy there knows it, with its time and author, at the end of the conversation.
// Retention removes it again with the last reply. The caller holds the lock of the conversation.
func (s *Service) restoreRoot(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, root rootRef) (uuid.UUID, error) {
	spaceID, id := scope.Space.ID, *root.original
	seq, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversation.ID})
	if err != nil {
		return uuid.Nil, fmt.Errorf("assign sequence number: %w", err)
	}
	_, err = scope.Queries.CreateCopiedMessage(ctx, dbgen.CreateCopiedMessageParams{
		SpaceID: spaceID, ID: id, ConversationID: conversation.ID, Seq: seq, AuthorID: root.writer, ClientID: root.message.ClientID,
		Body: "", Kind: root.message.Kind, CreatedAt: root.message.CreatedAt, PeerRevision: root.message.Revision, PeerMessageID: root.id,
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("store placeholder of root: %w", err)
	}
	deleted, err := s.emptyPlaceholder(ctx, scope, id, true)
	if err != nil {
		return uuid.Nil, err
	}
	shown, err := s.show(ctx, scope, deleted)
	if err != nil {
		return uuid.Nil, err
	}
	return id, s.emitMessage(ctx, scope, openapi.MessageCreated, shown, messageChange{})
}

// emptyPlaceholder makes a message that was just stored for the thread under it a placeholder: one somebody deleted, or
// one of retention (expired), which goes with the last reply and is no deletion to the other space.
func (s *Service) emptyPlaceholder(ctx context.Context, scope *tenant.Scope, id uuid.UUID, expired bool) (dbgen.Message, error) {
	spaceID := scope.Space.ID
	deleted, err := scope.Queries.MarkMessageDeleted(ctx, dbgen.MarkMessageDeletedParams{SpaceID: spaceID, ID: id})
	if err != nil {
		return dbgen.Message{}, fmt.Errorf("delete placeholder of root: %w", err)
	}
	if expired {
		if err := scope.Queries.ExpireMessages(ctx, dbgen.ExpireMessagesParams{SpaceID: spaceID, Ids: []uuid.UUID{id}}); err != nil {
			return dbgen.Message{}, fmt.Errorf("note that retention has removed the root: %w", err)
		}
	}
	return deleted, nil
}

// isNotFound reports whether err is the answer for something that does not exist.
func isNotFound(err error) bool {
	var refused *apierror.Error
	return errors.As(err, &refused) && refused.Code == apierror.CodeNotFound
}

// copyReactions makes the reactions of the other space's people on a message match what they gave there. It reports
// whether it changed anything.
func (s *Service) copyReactions(ctx context.Context, scope *tenant.Scope, message dbgen.Message, source sourceMessage, shadows map[uuid.UUID]uuid.UUID) (bool, error) {
	spaceID := scope.Space.ID
	current, err := scope.Queries.ListExternalReactions(ctx, dbgen.ListExternalReactionsParams{SpaceID: spaceID, MessageID: message.ID, PeerSpaceID: source.link.SpaceID})
	if err != nil {
		return false, fmt.Errorf("load reactions of the other space: %w", err)
	}
	type key struct {
		emoji  string
		member uuid.UUID
	}
	wanted := map[key]string{}
	for _, reaction := range source.reactions {
		// An emoji of the other space is nothing in this one (docs/specification.md 3.28): such a reaction stays there.
		if _, custom := customEmojiOf(reaction.Emoji); custom {
			continue
		}
		wanted[key{reaction.EmojiKey, shadows[reaction.MemberID]}] = reaction.Emoji
	}
	changed := false
	for _, reaction := range current {
		k := key{reaction.EmojiKey, reaction.MemberID}
		if _, keep := wanted[k]; keep {
			delete(wanted, k)
			continue
		}
		removed, err := scope.Queries.RemoveReaction(ctx, dbgen.RemoveReactionParams{SpaceID: spaceID, MessageID: message.ID, EmojiKey: reaction.EmojiKey, MemberID: reaction.MemberID})
		if err != nil {
			return false, fmt.Errorf("remove reaction: %w", err)
		}
		if removed > 0 {
			changed = true
			reacted(scope, message, tenant.ReactionRemoved, reaction.MemberID, reaction.Emoji)
		}
	}
	for k, emoji := range wanted {
		spelling, known, err := spellingOf(ctx, scope, message.ID, k.emoji)
		if err != nil {
			return false, err
		}
		if !known {
			spelling = emoji
		}
		added, err := scope.Queries.AddReaction(ctx, dbgen.AddReactionParams{SpaceID: spaceID, MessageID: message.ID, Emoji: spelling, EmojiKey: k.emoji, MemberID: k.member})
		if err != nil {
			return false, fmt.Errorf("store reaction: %w", err)
		}
		if added > 0 {
			changed = true
			reacted(scope, message, tenant.ReactionAdded, k.member, spelling)
		}
	}
	return changed, nil
}

// reacted tells the bots of this space that a stand-in's reaction came or went (3.26), one by one, as each reaction of
// a member of this space does: the copy of the message brings them all at once.
func reacted(scope *tenant.Scope, message dbgen.Message, kind tenant.OccurrenceKind, member uuid.UUID, emoji string) {
	scope.Outbox.Occur(tenant.Occurrence{
		Kind: kind, SpaceID: scope.Space.ID, ConversationID: message.ConversationID, MessageID: message.ID,
		MemberID: member, Emoji: emoji, Actor: member,
	})
}

// fileCopy is a file of the original that the copy of its message is to carry, with where its objects lie here.
type fileCopy struct {
	original  dbgen.File
	id        uuid.UUID
	objectKey string
	thumbnail *string
	// attached: the copy has the file already and only gets the thumbnail that came later.
	attached bool
	// late: the thumbnail was made after the file was recorded here, so that its record does not name it yet.
	late bool
	// lost: the original lost the file, so it goes from the copy; only its ID is set.
	lost bool
}

// copyFiles gives the copy of a message the released files of the original that it does not have yet, as files and
// objects of this space, in three steps: the file is recorded, not attached and not released; its objects are copied
// within the object store, outside any transaction; then it joins the message. A file the original lost (deleted) goes
// from the copy. A file that never gets past the first step is withdrawn after a day like every upload that was not sent
// (file_cleanup), with its objects; a run that is repeated finds the record and does not copy an object that is there. A
// thumbnail made after the first step comes with the run that knows it: the one that recorded the file attaches nothing
// once that run has shown its revision (copiedLater).
func (s *Service) copyFiles(ctx context.Context, source sourceMessage) error {
	peerSpaceID := source.link.PeerSpaceID
	var copies []fileCopy
	present := false
	err := s.tenants.InSpaceAsSystem(ctx, peerSpaceID, func(scope *tenant.Scope) error {
		copies, present = nil, false
		// Two runs for one message record its files one after the other: the second finds what the first recorded.
		if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: peerSpaceID, ID: source.link.PeerConversationID}); err != nil {
			if isNoRows(err) {
				return nil
			}
			return fmt.Errorf("lock copy of shared conversation: %w", err)
		}
		if current, err := activeLink(ctx, scope.Queries, peerSpaceID, source.link.PeerConversationID); err != nil || !linksBack(current, source.link) {
			return err
		}
		message, exists, err := counterpart(ctx, scope, source.link.PeerConversationID, source, false)
		if err != nil || !exists || message.DeletedAt != nil || copiedLater(message, source) {
			return err
		}
		present = true
		attached, err := scope.Queries.ListFileCopiesOfMessage(ctx, dbgen.ListFileCopiesOfMessageParams{SpaceID: peerSpaceID, MessageID: &message.ID})
		if err != nil {
			return fmt.Errorf("load files of copy: %w", err)
		}
		originals := make([]uuid.UUID, 0, len(source.files))
		for _, file := range source.files {
			originals = append(originals, file.ID)
		}
		pending, err := scope.Queries.ListPendingFileCopies(ctx, dbgen.ListPendingFileCopiesParams{
			SpaceID: peerSpaceID, ConversationID: &message.ConversationID, OriginalIds: originals,
		})
		if err != nil {
			return fmt.Errorf("load files being copied: %w", err)
		}
		for _, file := range source.files {
			if at := slices.IndexFunc(attached, func(row dbgen.ListFileCopiesOfMessageRow) bool { return sameID(row.OriginalID, &file.ID) }); at >= 0 {
				row := attached[at]
				if row.DeletedAt == nil && row.ThumbnailKey == nil && file.ThumbnailKey != nil {
					copies = append(copies, fileCopy{original: file, id: row.ID, objectKey: row.ObjectKey, thumbnail: thumbnailOf(row.ObjectKey, *file.ThumbnailKey), attached: true, late: true})
				}
				continue
			}
			if at := slices.IndexFunc(pending, func(row dbgen.ListPendingFileCopiesRow) bool { return sameID(row.OriginalID, &file.ID) }); at >= 0 {
				row := pending[at]
				planned := fileCopy{original: file, id: row.ID, objectKey: row.ObjectKey, thumbnail: row.ThumbnailKey}
				if row.ThumbnailKey == nil && file.ThumbnailKey != nil {
					planned.thumbnail, planned.late = thumbnailOf(row.ObjectKey, *file.ThumbnailKey), true
				}
				copies = append(copies, planned)
				continue
			}
			id, err := uuid.NewV7()
			if err != nil {
				return err
			}
			key, err := newObjectKey(peerSpaceID)
			if err != nil {
				return err
			}
			planned := fileCopy{original: file, id: id, objectKey: key}
			if file.ThumbnailKey != nil {
				planned.thumbnail = thumbnailOf(key, *file.ThumbnailKey)
			}
			err = scope.Queries.CreatePendingFileCopy(ctx, dbgen.CreatePendingFileCopyParams{
				SpaceID: peerSpaceID, ID: id, ConversationID: &message.ConversationID, UploaderID: message.AuthorID, Name: file.Name,
				Size: file.Size, MediaType: file.MediaType, ObjectKey: key, Width: file.Width, Height: file.Height,
				ThumbnailKey: planned.thumbnail, ThumbnailWidth: file.ThumbnailWidth, ThumbnailHeight: file.ThumbnailHeight, ThumbnailSize: file.ThumbnailSize,
				DurationMs: file.DurationMs, VideoWidth: file.VideoWidth, VideoHeight: file.VideoHeight, OriginalID: &file.ID,
			})
			if err != nil {
				return fmt.Errorf("record copy of file: %w", err)
			}
			copies = append(copies, planned)
		}
		// Only a file the original has lost goes: one this job merely did not see released is not lost.
		for _, row := range attached {
			if row.DeletedAt == nil && row.OriginalID != nil && slices.Contains(source.removedFiles, *row.OriginalID) {
				copies = append(copies, fileCopy{id: row.ID, lost: true})
			}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && !present) {
		return nil
	}
	if err != nil {
		return err
	}
	if len(copies) == 0 {
		return nil
	}
	for _, planned := range copies {
		if planned.lost {
			continue
		}
		if !planned.attached {
			if err := s.copyObject(ctx, planned.original.ObjectKey, planned.objectKey); err != nil {
				return err
			}
		}
		if planned.thumbnail != nil && planned.original.ThumbnailKey != nil {
			if err := s.copyObject(ctx, *planned.original.ThumbnailKey, *planned.thumbnail); err != nil {
				return err
			}
		}
	}
	err = s.tenants.InSpaceAsSystem(ctx, peerSpaceID, func(scope *tenant.Scope) error {
		return s.recordFiles(ctx, scope, source, copies)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// copiedLater reports whether a later revision of the source's message has reached its copy already: what this job read
// of its files is older than what the copy shows, and the job that copied that revision copies them. Every change to a
// message's files counts as a revision of the message (TouchMessage): its release, its thumbnail, its removal.
func copiedLater(message dbgen.Message, source sourceMessage) bool {
	return message.PeerRevision != nil && sameID(message.PeerMessageID, &source.message.ID) && *message.PeerRevision > source.message.Revision
}

// thumbnailOf is where the thumbnail of a copied file lies: next to its object, in the format of the original's.
func thumbnailOf(objectKey, original string) *string {
	key := objectKey + previewSuffixJPEG
	if previewType(original) == imaging.TypePNG {
		key = objectKey + previewSuffixPNG
	}
	return &key
}

// copyObject copies an object within the object store unless the target is there already, from a run before.
func (s *Service) copyObject(ctx context.Context, from, to string) error {
	_, err := s.store.Size(ctx, to)
	if err == nil {
		return nil
	}
	if !errors.Is(err, storage.ErrNotFound) {
		return fmt.Errorf("look for copied object: %w", err)
	}
	if err := s.store.Copy(ctx, from, to); err != nil {
		return fmt.Errorf("copy object: %w", err)
	}
	return nil
}

// recordFiles attaches the copied files to the copy of their message and takes away those the original lost.
func (s *Service) recordFiles(ctx context.Context, scope *tenant.Scope, source sourceMessage, copies []fileCopy) error {
	spaceID := scope.Space.ID
	conversationID := source.link.PeerConversationID
	if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: conversationID}); err != nil {
		if isNoRows(err) {
			return nil
		}
		return fmt.Errorf("lock copy of shared conversation: %w", err)
	}
	if current, err := activeLink(ctx, scope.Queries, spaceID, conversationID); err != nil || !linksBack(current, source.link) {
		return err
	}
	message, exists, err := counterpart(ctx, scope, conversationID, source, true)
	if err != nil || !exists || message.DeletedAt != nil || copiedLater(message, source) {
		return err
	}
	changed, lost := false, false
	// In the order of their IDs, in which their rows are locked.
	for _, planned := range slices.SortedFunc(slices.Values(copies), func(a, b fileCopy) int { return slices.Compare(a.id[:], b.id[:]) }) {
		if planned.lost {
			gone, err := scope.Queries.MarkAttachedFileDeleted(ctx, dbgen.MarkAttachedFileDeletedParams{SpaceID: spaceID, ID: planned.id, MessageID: &message.ID})
			if err != nil {
				return fmt.Errorf("remove file from copy: %w", err)
			}
			changed, lost = changed || gone > 0, lost || gone > 0
			continue
		}
		file := planned.original
		if planned.late {
			// Also on a file that has gone meanwhile, as in the job of the thumbnail; its message shows nothing of it.
			noted, err := scope.Queries.SetFileImage(ctx, dbgen.SetFileImageParams{
				SpaceID: spaceID, ID: planned.id, Width: file.Width, Height: file.Height, ThumbnailKey: planned.thumbnail,
				ThumbnailWidth: file.ThumbnailWidth, ThumbnailHeight: file.ThumbnailHeight, ThumbnailSize: file.ThumbnailSize,
			})
			if err != nil && !isNoRows(err) {
				return fmt.Errorf("record thumbnail of copied file: %w", err)
			}
			changed = changed || (err == nil && noted.DeletedAt == nil)
		}
		if planned.attached {
			continue
		}
		attached, err := scope.Queries.AttachFileCopy(ctx, dbgen.AttachFileCopyParams{SpaceID: spaceID, ID: planned.id, MessageID: &message.ID, Position: file.Position})
		if err != nil {
			return fmt.Errorf("attach copied file: %w", err)
		}
		changed = changed || attached > 0
	}
	if !changed {
		return nil
	}
	touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: message.ID})
	if err != nil {
		return fmt.Errorf("count change of message: %w", err)
	}
	// The names of its files are searched with its text.
	if err := s.index(ctx, scope, touched); err != nil {
		return err
	}
	shown, err := s.show(ctx, scope, touched)
	if err != nil {
		return err
	}
	// A file removed changes the message for the bots of this space, as it does where it was written (3.26); one that
	// arrives does not, as a release does not.
	change := messageChange{}
	if lost {
		change = messageChange{occurred: tenant.MessageChanged, actor: message.AuthorID}
	}
	return s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, change)
}

// SharedDirectArgs creates the copy of a direct message that somebody of another space opened with an external member
// who stands for MemberID here: a direct message of MemberID with the external member that stands for PeerMemberID.
// If the two have one already, that one becomes the copy, and the other space's side follows it (SharedRelinkArgs).
type SharedDirectArgs struct {
	SpaceID            uuid.UUID `json:"spaceId"`
	ConversationID     uuid.UUID `json:"conversationId"`
	MemberID           uuid.UUID `json:"memberId"`
	PeerSpaceID        uuid.UUID `json:"peerSpaceId"`
	PeerConversationID uuid.UUID `json:"peerConversationId"`
	PeerMemberID       uuid.UUID `json:"peerMemberId"`
	PeerSpaceName      string    `json:"peerSpaceName"`
}

func (SharedDirectArgs) Kind() string { return "shared_direct" }

type SharedDirectWorker struct {
	river.WorkerDefaults[SharedDirectArgs]
	service *Service
}

func NewSharedDirectWorker(service *Service) *SharedDirectWorker {
	return &SharedDirectWorker{service: service}
}

func (w *SharedDirectWorker) Work(ctx context.Context, job *river.Job[SharedDirectArgs]) error {
	s := w.service
	args := job.Args
	var opener memberSource
	err := s.tenants.InSpaceAsSystem(ctx, args.PeerSpaceID, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: args.PeerSpaceID, ID: args.PeerMemberID})
		if err != nil {
			return fmt.Errorf("load who opened the direct conversation: %w", err)
		}
		opener = sourceOf(row)
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	var pictures []pictureCopy
	refused := false
	// linked is the conversation here that the job linked, uuid.Nil if it linked none.
	linked := uuid.Nil
	err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		pictures, linked, refused = nil, uuid.Nil, false
		// A new external member and a new conversation come under the lock of the space.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		member, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: args.SpaceID, ID: args.MemberID})
		if isNoRows(err) || (err == nil && (member.Status != statusActive || member.Kind == memberKindExternal)) {
			refused = true
			return nil
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		// The two may have a direct message already. It comes before the stand-in in the order of locks (AGENTS.md); under
		// the lock of the space nobody opens one meanwhile.
		existing, err := lockDirectWith(ctx, scope, args.MemberID, args.PeerSpaceID, args.PeerMemberID)
		if err != nil {
			return err
		}
		openers := []memberSource{opener}
		if err := markGone(ctx, scope.Queries, openers); err != nil {
			return err
		}
		standIn, err := ensureShadow(ctx, scope, args.PeerSpaceID, args.PeerSpaceName, openers[0], true)
		if err != nil {
			return err
		}
		if !standIn.forgotten && !sameID(standIn.avatarID, opener.avatarID) {
			pictures = append(pictures, pictureCopy{source: opener.id, shadow: standIn.id, avatarID: opener.avatarID})
		}
		var conversation dbgen.Conversation
		if existing == nil {
			key := directKey([]uuid.UUID{args.MemberID, standIn.id})
			conversation, err = scope.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{
				SpaceID: args.SpaceID, ID: args.ConversationID, Kind: kindDM, DmKey: &key, CreatedBy: &standIn.id,
			})
			if err != nil {
				return fmt.Errorf("create copy of direct conversation: %w", err)
			}
			for _, memberID := range []uuid.UUID{args.MemberID, standIn.id} {
				if _, err := addMember(ctx, scope.Queries, &conversation, memberID); err != nil {
					return err
				}
			}
			// A bot that is written to is added (3.26), as when somebody here opens a direct message with it.
			membersMoved(scope.Outbox, args.SpaceID, conversation.ID, standIn.id, tenant.MemberJoined, args.MemberID)
			conversationsChanged(scope.Outbox, args.SpaceID, args.MemberID)
		} else {
			conversation = *existing
			link, err := activeLink(ctx, scope.Queries, args.SpaceID, conversation.ID)
			if err != nil {
				return err
			}
			if link != nil && link.PeerSpaceID == args.PeerSpaceID && link.PeerConversationID == args.PeerConversationID {
				// Linked by an earlier run of this job: the look at the opener's side below is still due.
				linked = conversation.ID
				return nil
			}
		}
		_, err = scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
			SpaceID: args.SpaceID, ConversationID: conversation.ID, PeerSpaceID: args.PeerSpaceID,
			PeerConversationID: args.PeerConversationID, PeerSpaceName: args.PeerSpaceName, Origin: false,
		})
		if err != nil {
			return fmt.Errorf("link copy of direct conversation: %w", err)
		}
		linked = conversation.ID
		if conversation.ID != args.ConversationID {
			relink := SharedRelinkArgs{
				SpaceID: args.PeerSpaceID, ConversationID: args.PeerConversationID, PeerSpaceID: args.SpaceID,
				PeerConversationID: conversation.ID, Expected: args.ConversationID,
			}
			if _, err := s.jobs.InsertTx(ctx, scope.Tx, relink, nil); err != nil {
				return fmt.Errorf("queue the other side's link: %w", err)
			}
		}
		return conversationChanged(ctx, scope.Queries, scope.Outbox, conversation, false)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		refused, err = true, nil
	}
	if err != nil {
		return err
	}
	if refused {
		// Nobody is here to write to: the side that opened the direct message ends its link instead of copying into
		// nothing.
		return s.endFromPeer(ctx, SharedEndArgs{
			SpaceID: args.PeerSpaceID, ConversationID: args.PeerConversationID, PeerSpaceID: args.SpaceID, PeerConversationID: args.ConversationID,
		})
	}
	// As for a channel (SharedStartWorker): the opener's side may have ended before this one was linked. It still links
	// to the copy it expected or, until the relink arrives, to the one found here.
	if linked != uuid.Nil {
		ended, err := s.peerEnded(ctx, args.PeerSpaceID, args.PeerConversationID, args.SpaceID, args.ConversationID)
		if err == nil && ended && linked != args.ConversationID {
			ended, err = s.peerEnded(ctx, args.PeerSpaceID, args.PeerConversationID, args.SpaceID, linked)
		}
		if err != nil {
			return err
		}
		if ended {
			return s.endFromPeer(ctx, SharedEndArgs{
				SpaceID: args.SpaceID, ConversationID: linked, PeerSpaceID: args.PeerSpaceID, PeerConversationID: args.PeerConversationID,
			})
		}
	}
	return s.copyPictures(ctx, args.PeerSpaceID, args.SpaceID, pictures)
}

// lockDirectWith locks the direct message of a member with the stand-in of somebody from the other space, nil if the two
// have none. The caller holds the lock of the space.
func lockDirectWith(ctx context.Context, scope *tenant.Scope, memberID, peerSpaceID, peerMemberID uuid.UUID) (*dbgen.Conversation, error) {
	standIn, err := findShadow(ctx, scope.Queries, scope.Space.ID, peerSpaceID, peerMemberID)
	if err != nil || standIn == nil {
		return nil, err
	}
	key := directKey([]uuid.UUID{memberID, standIn.id})
	found, err := scope.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: scope.Space.ID, DmKey: &key})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("look up direct conversation: %w", err)
	}
	conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: scope.Space.ID, ID: found.ID})
	if err != nil {
		return nil, fmt.Errorf("lock direct conversation: %w", err)
	}
	return &conversation, nil
}

// SharedRelinkArgs has the side of a direct conversation that opened it follow the copy the other space already had.
// Expected is the copy it expected, so that a relink that comes late changes nothing.
type SharedRelinkArgs struct {
	SpaceID            uuid.UUID `json:"spaceId"`
	ConversationID     uuid.UUID `json:"conversationId"`
	PeerSpaceID        uuid.UUID `json:"peerSpaceId"`
	PeerConversationID uuid.UUID `json:"peerConversationId"`
	Expected           uuid.UUID `json:"expected"`
}

func (SharedRelinkArgs) Kind() string { return "shared_relink" }

type SharedRelinkWorker struct {
	river.WorkerDefaults[SharedRelinkArgs]
	service *Service
}

func NewSharedRelinkWorker(service *Service) *SharedRelinkWorker {
	return &SharedRelinkWorker{service: service}
}

func (w *SharedRelinkWorker) Work(ctx context.Context, job *river.Job[SharedRelinkArgs]) error {
	args := job.Args
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID}); err != nil {
			if isNoRows(err) {
				return nil
			}
			return fmt.Errorf("lock direct conversation: %w", err)
		}
		_, err := scope.Queries.RelinkSharedConversation(ctx, dbgen.RelinkSharedConversationParams{
			SpaceID: args.SpaceID, ConversationID: args.ConversationID, PeerSpaceID: args.PeerSpaceID,
			PeerConversationID: args.PeerConversationID, Expected: args.Expected,
		})
		if err != nil {
			return fmt.Errorf("relink direct conversation: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// SharedLeaveArgs takes a member out of one side of a shared conversation, because they take part through the other
// side since they joined its space as well (StandInJoined).
type SharedLeaveArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	ConversationID uuid.UUID `json:"conversationId"`
	MemberID       uuid.UUID `json:"memberId"`
}

func (SharedLeaveArgs) Kind() string { return "shared_leave" }

type SharedLeaveWorker struct {
	river.WorkerDefaults[SharedLeaveArgs]
	service *Service
}

func NewSharedLeaveWorker(service *Service) *SharedLeaveWorker {
	return &SharedLeaveWorker{service: service}
}

func (w *SharedLeaveWorker) Work(ctx context.Context, job *river.Job[SharedLeaveArgs]) error {
	args := job.Args
	s := w.service
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := lockDiscarding(ctx, scope.Queries, args.SpaceID, []uuid.UUID{args.ConversationID}, true); err != nil {
			return err
		}
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock shared conversation: %w", err)
		}
		if err := s.forgetChannel(ctx, scope.Tx, scope.Queries, scope.Outbox, args.SpaceID, args.ConversationID, args.MemberID); err != nil {
			return err
		}
		removed, err := scope.Queries.RemoveConversationMember(ctx, dbgen.RemoveConversationMemberParams{
			SpaceID: args.SpaceID, ConversationID: args.ConversationID, MemberID: args.MemberID,
		})
		if err != nil {
			return fmt.Errorf("take member out of shared conversation: %w", err)
		}
		if removed == 0 {
			return nil
		}
		if err := countMembers(ctx, scope.Queries, &conversation, -1); err != nil {
			return err
		}
		// They take part through the other space from now on; the bots of the conversation hear that they left.
		membersMoved(scope.Outbox, args.SpaceID, args.ConversationID, args.MemberID, tenant.MemberLeft, args.MemberID)
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, args.SpaceID, args.ConversationID); err != nil {
			return err
		}
		empty, err := abandoned(ctx, scope.Queries, args.SpaceID, args.ConversationID, conversation.Kind, conversation.MemberCount)
		if err != nil {
			return err
		}
		if empty {
			if err := s.discard(ctx, scope.Tx, scope.Queries, scope.Outbox, args.SpaceID, args.ConversationID); err != nil {
				return err
			}
		}
		conversationsChanged(scope.Outbox, args.SpaceID, args.MemberID)
		conversationMembersChanged(scope.Outbox, conversation)
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// SharedReturnArgs has a member take the place of the stand-in of the same person in the channels the space shared with
// the stand-in's space (StandInReturned).
type SharedReturnArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	StandInID uuid.UUID `json:"standInId"`
	MemberID  uuid.UUID `json:"memberId"`
}

func (SharedReturnArgs) Kind() string { return "shared_return" }

type SharedReturnWorker struct {
	river.WorkerDefaults[SharedReturnArgs]
	service *Service
}

func NewSharedReturnWorker(service *Service) *SharedReturnWorker {
	return &SharedReturnWorker{service: service}
}

// Work moves the member into one channel after the other, each in a transaction of its own, as a channel comes before its
// members in the order of locks (AGENTS.md). The channels are listed once, without the lock of the space: whether the
// stand-in still is in one is settled under that lock, when its turn comes (move).
func (w *SharedReturnWorker) Work(ctx context.Context, job *river.Job[SharedReturnArgs]) error {
	err := w.work(ctx, job.Args)
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

func (w *SharedReturnWorker) work(ctx context.Context, args SharedReturnArgs) error {
	var channels []uuid.UUID
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		channels, err = scope.Queries.ListSharedConversationsOfMember(ctx, dbgen.ListSharedConversationsOfMemberParams{SpaceID: args.SpaceID, MemberID: args.StandInID})
		if err != nil {
			return fmt.Errorf("list shared conversations of the stand-in: %w", err)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, channelID := range channels {
		if err := w.move(ctx, args, &channelID); err != nil {
			return err
		}
	}
	return w.move(ctx, args, nil)
}

// move has the member take the stand-in's place in a channel; without one, it marks the stand-in as gone where it is in
// no channel any more.
func (w *SharedReturnWorker) move(ctx context.Context, args SharedReturnArgs, channelID *uuid.UUID) error {
	s := w.service
	return s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		// Who belongs to a conversation changes under the lock of the space.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		standIns, err := scope.Queries.ListExternalMembersOf(ctx, dbgen.ListExternalMembersOfParams{SpaceID: args.SpaceID, MemberIds: []uuid.UUID{args.StandInID}})
		if err != nil {
			return fmt.Errorf("load whom the stand-in stands for: %w", err)
		}
		if len(standIns) == 0 {
			return nil
		}
		standIn := standIns[0]
		if channelID == nil {
			if err := scope.Queries.RemoveUnsharedExternalMembers(ctx, dbgen.RemoveUnsharedExternalMembersParams{SpaceID: args.SpaceID, PeerSpaceID: standIn.PeerSpaceID}); err != nil {
				return fmt.Errorf("mark the other space's people as gone: %w", err)
			}
			return nil
		}
		member, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: args.SpaceID, ID: args.MemberID})
		if isNoRows(err) || (err == nil && (member.Status != statusActive || member.Kind != memberKindPerson)) {
			// Gone again meanwhile: the stand-in stays in the channel.
			return nil
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		// The stand-in left the channel since it was listed: the person was taken out of it, or is in it as the member
		// already. There is no place left to take.
		if there, err := membershipOf(ctx, scope.Queries, args.SpaceID, *channelID, standIn.MemberID); err != nil || there == nil {
			return err
		}
		link, err := activeLink(ctx, scope.Queries, args.SpaceID, *channelID)
		if err != nil || link == nil || link.PeerSpaceID != standIn.PeerSpaceID || !link.Origin {
			return err
		}
		return s.takeStandInsPlace(ctx, scope.Tx, scope.Queries, scope.Outbox, *link, standIn.MemberID, member.ID, standIn.PeerMemberID)
	})
}

// SharedForgetArgs has a space forget the stand-ins of an account that is being deleted (ForgetAccount), and its name in
// what messages forward from another space (3.32).
type SharedForgetArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	AccountID uuid.UUID `json:"accountId"`
}

func (SharedForgetArgs) Kind() string { return "shared_forget" }

type SharedForgetWorker struct {
	river.WorkerDefaults[SharedForgetArgs]
	service *Service
}

func NewSharedForgetWorker(service *Service) *SharedForgetWorker {
	return &SharedForgetWorker{service: service}
}

func (w *SharedForgetWorker) Work(ctx context.Context, job *river.Job[SharedForgetArgs]) error {
	args := job.Args
	err := w.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		// Several members change: under the lock of the space (AGENTS.md).
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		// They come in the order of their IDs, in which their rows are locked.
		standIns, err := scope.Queries.ListStandInsOfAccount(ctx, dbgen.ListStandInsOfAccountParams{SpaceID: args.SpaceID, AccountID: &args.AccountID})
		if err != nil {
			return fmt.Errorf("list stand-ins of account: %w", err)
		}
		for _, memberID := range standIns {
			if err := forgetStandIn(ctx, scope, memberID); err != nil {
				return err
			}
			if err := memberShown(ctx, scope, memberID); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		err = w.service.forgetForwardAuthor(ctx, args.SpaceID, args.AccountID)
	}
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
