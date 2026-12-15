package chat

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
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
}

func sourceOf(row dbgen.GetSharedMemberSourceRow) memberSource {
	return memberSource{id: row.ID, kind: row.Kind, accountID: row.AccountID, name: row.Name, avatarID: row.AvatarID}
}

// external reports whether the member is the stand-in of somebody of another space.
func (m memberSource) external() bool {
	return m.kind == memberKindExternal
}

// shadow is the external member that stands for somebody of the other space here.
type shadow struct {
	id       uuid.UUID
	avatarID *uuid.UUID
	// changed: the job created the member or gave it another name.
	changed bool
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
	return &shadow{id: row.MemberID, avatarID: row.AvatarID}, nil
}

// ensureShadow returns the external member that stands for a member of the other space, created or renamed after
// it. Whoever creates one holds the lock of the space.
func ensureShadow(ctx context.Context, scope *tenant.Scope, peerSpaceID uuid.UUID, peerSpaceName string, source memberSource) (shadow, error) {
	found, err := findShadow(ctx, scope.Queries, scope.Space.ID, peerSpaceID, source.id)
	if err != nil {
		return shadow{}, err
	}
	if found == nil {
		id, err := uuid.NewV7()
		if err != nil {
			return shadow{}, err
		}
		err = scope.Queries.CreateExternalMembership(ctx, dbgen.CreateExternalMembershipParams{
			SpaceID: scope.Space.ID, ID: id, DisplayName: source.name, ExternalSpace: &peerSpaceName,
		})
		if err != nil {
			return shadow{}, fmt.Errorf("create external member: %w", err)
		}
		err = scope.Queries.CreateExternalMember(ctx, dbgen.CreateExternalMemberParams{
			SpaceID: scope.Space.ID, MemberID: id, PeerSpaceID: peerSpaceID, PeerMemberID: source.id, PeerAccountID: source.accountID,
		})
		if err != nil {
			return shadow{}, fmt.Errorf("note whom the external member stands for: %w", err)
		}
		return shadow{id: id, changed: true}, nil
	}
	renamed, err := scope.Queries.UpdateExternalMembership(ctx, dbgen.UpdateExternalMembershipParams{
		SpaceID: scope.Space.ID, ID: found.id, DisplayName: source.name, ExternalSpace: peerSpaceName, Status: statusActive,
	})
	if err != nil {
		return shadow{}, fmt.Errorf("rename external member: %w", err)
	}
	found.changed = renamed > 0
	return *found, nil
}

// shadowsMissing reports whether any of the sources has no external member here yet: then the job takes the lock of
// the space before anything else.
func shadowsMissing(ctx context.Context, queries *dbgen.Queries, spaceID, peerSpaceID uuid.UUID, sources []memberSource) (bool, error) {
	for _, source := range sources {
		found, err := findShadow(ctx, queries, spaceID, peerSpaceID, source.id)
		if err != nil {
			return false, err
		}
		if found == nil {
			return true, nil
		}
	}
	return false, nil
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

// waitForPeer turns the other side not being linked yet into a pause, for as long as it is worth waiting.
func waitForPeer(err error, link dbgen.SharedConversation, now time.Time) error {
	if !errors.Is(err, errNotLinked) {
		return err
	}
	if now.Sub(link.CreatedAt) > sharedPatience {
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
		// Between the invitation and its acceptance the channel may have been archived, made the main channel or
		// shared with somebody else, or the space deleted: the other side's copy is then linked to nothing.
		if scope.Space.DeletedAt != nil || !isChannel(conversation) || conversation.IsMain || conversation.ArchivedAt != nil {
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
	if err != nil || !refused {
		return err
	}
	return w.service.endFromPeer(ctx, SharedEndArgs{
		SpaceID: args.PeerSpaceID, ConversationID: args.PeerConversationID, PeerSpaceID: args.SpaceID, PeerConversationID: args.ConversationID,
	})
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
		applied, err := scope.Queries.ApplyPeerMembers(ctx, dbgen.ApplyPeerMembersParams{SpaceID: scope.Space.ID, ConversationID: conversation.ID, Seq: args.Seq})
		if err != nil {
			return fmt.Errorf("note copy of members: %w", err)
		}
		if applied == 0 {
			// A copy of a later change has been here already, or the link has ended meanwhile.
			return nil
		}
		wanted := make([]uuid.UUID, 0, len(sources))
		for _, source := range sources {
			found, err := ensureShadow(ctx, scope, args.SpaceID, spaceName, source)
			if err != nil {
				return err
			}
			wanted = append(wanted, found.id)
			if found.changed {
				if err := memberShown(ctx, scope, found.id); err != nil {
					return err
				}
			}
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
		moved := false
		for _, memberID := range wanted {
			added, err := addMember(ctx, scope.Queries, &conversation, memberID)
			if err != nil {
				return err
			}
			moved = moved || added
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
			}
		}
		if err := scope.Queries.RemoveUnsharedExternalMembers(ctx, dbgen.RemoveUnsharedExternalMembersParams{SpaceID: scope.Space.ID, PeerSpaceID: args.SpaceID}); err != nil {
			return fmt.Errorf("mark the other space's people as gone: %w", err)
		}
		if moved {
			conversationMembersChanged(scope.Outbox, conversation)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err := waitForPeer(err, *link, s.now()); err != nil {
		return err
	}
	return s.copyPictures(ctx, args.SpaceID, link.PeerSpaceID, pictures)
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
	images := make(map[uuid.UUID]dbgen.GetMemberAvatarRow, len(pictures))
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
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
		for _, picture := range pictures {
			image, found := images[picture.source]
			if !found {
				if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: peerSpaceID, MemberID: picture.shadow}); err != nil {
					return fmt.Errorf("remove picture of external member: %w", err)
				}
				if err := scope.Queries.NoteMemberAvatar(ctx, dbgen.NoteMemberAvatarParams{SpaceID: peerSpaceID, ID: picture.shadow}); err != nil {
					return fmt.Errorf("note picture of external member: %w", err)
				}
			} else {
				err := scope.Queries.SetMemberAvatar(ctx, dbgen.SetMemberAvatarParams{
					SpaceID: peerSpaceID, MemberID: picture.shadow, ID: image.ID, MediaType: image.MediaType, Data: image.Data,
				})
				if err != nil {
					return fmt.Errorf("store picture of external member: %w", err)
				}
				if err := scope.Queries.NoteMemberAvatar(ctx, dbgen.NoteMemberAvatarParams{SpaceID: peerSpaceID, ID: picture.shadow, AvatarID: &image.ID}); err != nil {
					return fmt.Errorf("note picture of external member: %w", err)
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
	// origin: the message was written in this space, not copied into it.
	origin    bool
	author    memberSource
	spaceName string
	texts     tokenTexts
	files     []dbgen.File
	reactions []dbgen.ListOwnReactionsRow
	reactors  map[uuid.UUID]memberSource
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
	if errors.Is(err, errRootMissing) {
		root := SharedMessageArgs{SpaceID: args.SpaceID, MessageID: *source.message.ThreadRootID, Root: true}
		err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
			_, err := s.jobs.InsertTx(ctx, scope.Tx, root, nil)
			return err
		})
		if err != nil {
			return fmt.Errorf("queue copy of root: %w", err)
		}
		return river.JobSnooze(sharedSnooze)
	}
	if err := waitForPeer(err, source.link, s.now()); err != nil || !source.origin {
		return err
	}
	return s.copyFiles(ctx, source)
}

// readSourceMessage reads what the other space is to copy of a message. found is false for a message that is gone or
// no longer in a shared conversation.
func (s *Service) readSourceMessage(ctx context.Context, spaceID, messageID uuid.UUID) (sourceMessage, bool, error) {
	var source sourceMessage
	found := false
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		message, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: messageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		link, err := activeLink(ctx, scope.Queries, spaceID, message.ConversationID)
		if err != nil || link == nil {
			return err
		}
		author, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: spaceID, ID: message.AuthorID})
		if err != nil {
			return fmt.Errorf("load author: %w", err)
		}
		source = sourceMessage{message: message, link: *link, author: sourceOf(author), spaceName: scope.Space.Name}
		source.origin = !source.author.external()
		if source.origin && message.DeletedAt == nil {
			if source.texts, err = readTokenTexts(ctx, scope, *link, message); err != nil {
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
	needed := make([]memberSource, 0, len(source.reactors)+1)
	if source.origin {
		needed = append(needed, source.author)
	}
	for _, reactor := range source.reactors {
		needed = append(needed, reactor)
	}
	missing, err := shadowsMissing(ctx, scope.Queries, spaceID, source.link.SpaceID, needed)
	if err != nil {
		return err
	}
	if missing {
		// A new member of the space comes before the conversation in the order of locks.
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
	message, err := scope.Queries.LockMessageAnywhere(ctx, dbgen.LockMessageAnywhereParams{SpaceID: spaceID, ID: source.message.ID})
	exists := err == nil
	if err != nil && !isNoRows(err) {
		return fmt.Errorf("lock copy of message: %w", err)
	}
	if exists && message.ConversationID != conversation.ID {
		return nil
	}
	if exists && message.PeerRevision != nil && *message.PeerRevision >= source.message.Revision {
		return nil
	}
	shadows := make(map[uuid.UUID]uuid.UUID, len(needed))
	for _, member := range needed {
		found, err := ensureShadow(ctx, scope, source.link.SpaceID, source.spaceName, member)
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
			before := source.message.CreatedAt.Before(source.link.CreatedAt)
			if source.message.DeletedAt != nil || (before && !asRoot && source.message.ThreadRootID == nil) || (before && source.message.ThreadRootID != nil) {
				// Nothing to copy: gone, or said before the connection began and needed by no reply.
				return nil
			}
			stored := false
			if message, stored, err = s.storeCopy(ctx, scope, conversation, source, shadows[source.author.id], standIns); err != nil || !stored {
				return err
			}
			exists, emitted = true, true
		case message.DeletedAt != nil:
			// Deleted here, by its author's space or by whoever manages this one: it stays deleted.
			return nil
		case source.message.DeletedAt != nil:
			deleted, pin, err := s.erase(ctx, scope, message.ID)
			if err != nil {
				return err
			}
			if err := s.announceErased(ctx, scope, deleted, pin); err != nil {
				return err
			}
			return setPeerRevision(ctx, scope, message.ID, source.message.Revision)
		default:
			text := translateText(source.message.Body, source.texts, standIns)
			if text != message.Body {
				named, before := mentionsIn(text), mentionsIn(message.Body)
				if message, err = s.rewrite(ctx, scope, message.ID, text, named, before); err != nil {
					return err
				}
				shown, err := s.show(ctx, scope, message)
				if err != nil {
					return err
				}
				if err := s.announceRewrite(ctx, scope, message, shown, named, before); err != nil {
					return err
				}
				emitted = true
			}
		}
	}
	if !exists || message.DeletedAt != nil {
		return nil
	}
	reacted, err := s.copyReactions(ctx, scope, message, source, shadows)
	if err != nil {
		return err
	}
	if reacted && !emitted {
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
	return setPeerRevision(ctx, scope, message.ID, source.message.Revision)
}

func setPeerRevision(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, revision int32) error {
	if _, err := scope.Queries.SetPeerRevision(ctx, dbgen.SetPeerRevisionParams{SpaceID: scope.Space.ID, ID: messageID, PeerRevision: revision}); err != nil {
		return fmt.Errorf("note copied revision: %w", err)
	}
	return nil
}

// storeCopy stores the copy of a message of the other space, as its external member wrote it here: with its ID, its
// client ID, its time and label, and the next sequence number of this conversation or of its thread. It reports
// whether there was a place for it: a reply whose root is deleted here without answers has none. The caller holds the
// lock of the conversation.
func (s *Service) storeCopy(ctx context.Context, scope *tenant.Scope, conversation dbgen.Conversation, source sourceMessage, author uuid.UUID, standIns map[uuid.UUID]uuid.UUID) (dbgen.Message, bool, error) {
	spaceID := scope.Space.ID
	original := source.message
	text := translateText(original.Body, source.texts, standIns)
	named := mentionsIn(text)
	var root *dbgen.Message
	var seq int64
	var err error
	if original.ThreadRootID != nil {
		copied, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: *original.ThreadRootID})
		if isNoRows(err) {
			return dbgen.Message{}, false, errRootMissing
		}
		if err != nil {
			return dbgen.Message{}, false, fmt.Errorf("look up copy of root: %w", err)
		}
		if copied.ConversationID != conversation.ID {
			return dbgen.Message{}, false, nil
		}
		if root, err = s.noteReply(ctx, scope, conversation.ID, *original.ThreadRootID, author); err != nil {
			if isNotFound(err) {
				return dbgen.Message{}, false, nil
			}
			return dbgen.Message{}, false, err
		}
		seq = root.LastReplySeq
	} else if seq, err = scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversation.ID}); err != nil {
		return dbgen.Message{}, false, fmt.Errorf("assign sequence number: %w", err)
	}
	message, err := scope.Queries.CreateCopiedMessage(ctx, dbgen.CreateCopiedMessageParams{
		SpaceID: spaceID, ID: original.ID, ConversationID: conversation.ID, Seq: seq, AuthorID: author, ClientID: original.ClientID,
		Body: text, Kind: original.Kind, ThreadRootID: original.ThreadRootID, LabelName: original.LabelName,
		LabelEmoji: original.LabelEmoji, CreatedAt: original.CreatedAt, PeerRevision: original.Revision,
	})
	if err != nil {
		return dbgen.Message{}, false, fmt.Errorf("store copy of message: %w", err)
	}
	if err := recordMentions(ctx, scope, message, named, nil); err != nil {
		return message, false, err
	}
	if err := s.notePreviews(ctx, scope, message, true); err != nil {
		return message, false, err
	}
	if err := index(ctx, scope, message.ID); err != nil {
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
	if err := s.emitMessage(ctx, scope, openapi.MessageCreated, shown, messageChange{}); err != nil {
		return message, false, err
	}
	if root != nil {
		if err := s.threadMoved(ctx, scope, *root); err != nil {
			return message, false, err
		}
	}
	return message, true, nil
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
		changed = changed || removed > 0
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
		changed = changed || added > 0
	}
	return changed, nil
}

// fileCopy is a file of the original that the copy of its message is to carry, with where its objects go here.
type fileCopy struct {
	file      dbgen.File
	objectKey string
	thumbnail *string
	// existing: the copy has the file already and only gets the thumbnail that came later.
	existing *uuid.UUID
}

// copyFiles gives the copy of a message the released files of the original that it does not have yet, each as
// objects of this space: copied in the object store first, outside any transaction, and then recorded. A file
// recorded already is not copied again; a thumbnail that came later is. A file removed from the original goes from
// the copy as well. An object whose record then fails stays behind without one, as an abandoned upload would, until
// the space is removed.
func (s *Service) copyFiles(ctx context.Context, source sourceMessage) error {
	peerSpaceID := source.link.PeerSpaceID
	var existing []dbgen.ListFileIDsOfMessageRow
	present := false
	err := s.tenants.InSpaceAsSystem(ctx, peerSpaceID, func(scope *tenant.Scope) error {
		message, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: peerSpaceID, ID: source.message.ID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load copy of message: %w", err)
		}
		if message.DeletedAt != nil {
			return nil
		}
		present = true
		existing, err = scope.Queries.ListFileIDsOfMessage(ctx, dbgen.ListFileIDsOfMessageParams{SpaceID: peerSpaceID, MessageID: &message.ID})
		if err != nil {
			return fmt.Errorf("load files of copy: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) || (err == nil && !present) {
		return nil
	}
	if err != nil {
		return err
	}
	var copies []fileCopy
	var removed []uuid.UUID
	for _, file := range source.files {
		at := slices.IndexFunc(existing, func(row dbgen.ListFileIDsOfMessageRow) bool { return row.ID == file.ID })
		if at < 0 {
			key, err := newObjectKey(peerSpaceID)
			if err != nil {
				return err
			}
			copies = append(copies, fileCopy{file: file, objectKey: key})
			continue
		}
		row := existing[at]
		if row.DeletedAt == nil && row.ThumbnailKey == nil && file.ThumbnailKey != nil {
			copies = append(copies, fileCopy{file: file, objectKey: row.ObjectKey, existing: &row.ID})
		}
	}
	for _, row := range existing {
		if row.DeletedAt == nil && !slices.ContainsFunc(source.files, func(file dbgen.File) bool { return file.ID == row.ID }) {
			removed = append(removed, row.ID)
		}
	}
	if len(copies) == 0 && len(removed) == 0 {
		return nil
	}
	for i, planned := range copies {
		if planned.existing == nil {
			if err := s.store.Copy(ctx, planned.file.ObjectKey, planned.objectKey); err != nil {
				return fmt.Errorf("copy object of file: %w", err)
			}
		}
		if planned.file.ThumbnailKey != nil {
			thumbnail := planned.objectKey + previewSuffixJPEG
			if previewType(*planned.file.ThumbnailKey) != previewType(thumbnail) {
				thumbnail = planned.objectKey + previewSuffixPNG
			}
			if err := s.store.Copy(ctx, *planned.file.ThumbnailKey, thumbnail); err != nil {
				return fmt.Errorf("copy thumbnail of file: %w", err)
			}
			copies[i].thumbnail = &thumbnail
		}
	}
	err = s.tenants.InSpaceAsSystem(whileMirroring(ctx), peerSpaceID, func(scope *tenant.Scope) error {
		return s.recordFiles(whileMirroring(ctx), scope, source, copies, removed)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// recordFiles records the copied files on the copy of their message and takes away those the original lost.
func (s *Service) recordFiles(ctx context.Context, scope *tenant.Scope, source sourceMessage, copies []fileCopy, removed []uuid.UUID) error {
	spaceID := scope.Space.ID
	message, err := scope.Queries.GetMessageAnywhere(ctx, dbgen.GetMessageAnywhereParams{SpaceID: spaceID, ID: source.message.ID})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load copy of message: %w", err)
	}
	if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: spaceID, ID: message.ConversationID}); err != nil {
		if isNoRows(err) {
			return nil
		}
		return fmt.Errorf("lock copy of shared conversation: %w", err)
	}
	if message, err = scope.Queries.LockMessageAnywhere(ctx, dbgen.LockMessageAnywhereParams{SpaceID: spaceID, ID: message.ID}); err != nil {
		return fmt.Errorf("lock copy of message: %w", err)
	}
	if message.DeletedAt != nil {
		return nil
	}
	changed := false
	for _, planned := range copies {
		file := planned.file
		if planned.existing != nil {
			_, err := scope.Queries.SetFileImage(ctx, dbgen.SetFileImageParams{
				SpaceID: spaceID, ID: *planned.existing, Width: file.Width, Height: file.Height, ThumbnailKey: planned.thumbnail,
				ThumbnailWidth: file.ThumbnailWidth, ThumbnailHeight: file.ThumbnailHeight,
			})
			if err != nil && !isNoRows(err) {
				return fmt.Errorf("record thumbnail of copied file: %w", err)
			}
			changed = changed || err == nil
			continue
		}
		_, err := scope.Queries.CopyFile(ctx, dbgen.CopyFileParams{
			SpaceID: spaceID, ID: file.ID, ConversationID: &message.ConversationID, UploaderID: message.AuthorID, Name: file.Name,
			Size: file.Size, MediaType: file.MediaType, ObjectKey: planned.objectKey, Width: file.Width, Height: file.Height,
			ThumbnailKey: planned.thumbnail, ThumbnailWidth: file.ThumbnailWidth, ThumbnailHeight: file.ThumbnailHeight,
			MessageID: &message.ID, Position: file.Position,
		})
		if err != nil && !isNoRows(err) {
			return fmt.Errorf("record copied file: %w", err)
		}
		changed = changed || err == nil
	}
	for _, fileID := range removed {
		gone, err := scope.Queries.MarkAttachedFileDeleted(ctx, dbgen.MarkAttachedFileDeletedParams{SpaceID: spaceID, ID: fileID, MessageID: &message.ID})
		if err != nil {
			return fmt.Errorf("remove file from copy: %w", err)
		}
		changed = changed || gone > 0
	}
	if !changed {
		return nil
	}
	touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: message.ID})
	if err != nil {
		return fmt.Errorf("count change of message: %w", err)
	}
	// The names of its files are searched with its text.
	if err := index(ctx, scope, message.ID); err != nil {
		return err
	}
	shown, err := s.show(ctx, scope, touched)
	if err != nil {
		return err
	}
	return s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{})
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
	err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		// A new external member and a new conversation come under the lock of the space.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		member, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: args.SpaceID, ID: args.MemberID})
		if isNoRows(err) || (err == nil && (member.Status != statusActive || member.Kind == memberKindExternal)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load member: %w", err)
		}
		standIn, err := ensureShadow(ctx, scope, args.PeerSpaceID, args.PeerSpaceName, opener)
		if err != nil {
			return err
		}
		if !sameID(standIn.avatarID, opener.avatarID) {
			pictures = append(pictures, pictureCopy{source: opener.id, shadow: standIn.id, avatarID: opener.avatarID})
		}
		key := directKey([]uuid.UUID{args.MemberID, standIn.id})
		conversation, err := scope.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: args.SpaceID, DmKey: &key})
		switch {
		case isNoRows(err):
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
			conversationsChanged(scope.Outbox, args.SpaceID, args.MemberID)
		case err != nil:
			return fmt.Errorf("look up direct conversation: %w", err)
		default:
			if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: conversation.ID}); err != nil {
				return fmt.Errorf("lock direct conversation: %w", err)
			}
			link, err := activeLink(ctx, scope.Queries, args.SpaceID, conversation.ID)
			if err != nil {
				return err
			}
			if link != nil && link.PeerSpaceID == args.PeerSpaceID && link.PeerConversationID == args.PeerConversationID {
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
		return nil
	}
	if err != nil {
		return err
	}
	return s.copyPictures(ctx, args.PeerSpaceID, args.SpaceID, pictures)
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
		link, err := activeLink(ctx, scope.Queries, args.SpaceID, args.ConversationID)
		if err != nil || link == nil || link.PeerSpaceID != args.PeerSpaceID || link.PeerConversationID != args.Expected {
			return err
		}
		_, err = scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
			SpaceID: args.SpaceID, ConversationID: args.ConversationID, PeerSpaceID: args.PeerSpaceID,
			PeerConversationID: args.PeerConversationID, PeerSpaceName: link.PeerSpaceName, Origin: true,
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
		conversation, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: args.SpaceID, ID: args.ConversationID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock shared conversation: %w", err)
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
		if err := forgetChannel(ctx, scope.Queries, args.SpaceID, args.ConversationID, args.MemberID); err != nil {
			return err
		}
		if err := countMembers(ctx, scope.Queries, &conversation, -1); err != nil {
			return err
		}
		if err := s.sharedMembersChanged(ctx, scope.Tx, scope.Queries, args.SpaceID, args.ConversationID); err != nil {
			return err
		}
		if conversation.Kind == kindPrivate && conversation.MemberCount == 0 {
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

// SharedForgetArgs has a space forget the stand-in of a member of another space whose account is deleted.
type SharedForgetArgs struct {
	SpaceID      uuid.UUID `json:"spaceId"`
	PeerSpaceID  uuid.UUID `json:"peerSpaceId"`
	PeerMemberID uuid.UUID `json:"peerMemberId"`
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
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		standIn, err := findShadow(ctx, scope.Queries, args.SpaceID, args.PeerSpaceID, args.PeerMemberID)
		if err != nil || standIn == nil {
			return err
		}
		if err := scope.Queries.ForgetExternalMember(ctx, dbgen.ForgetExternalMemberParams{SpaceID: args.SpaceID, ID: standIn.id}); err != nil {
			return fmt.Errorf("forget stand-in: %w", err)
		}
		if err := scope.Queries.ForgetExternalAccount(ctx, dbgen.ForgetExternalAccountParams{SpaceID: args.SpaceID, MemberID: standIn.id}); err != nil {
			return fmt.Errorf("forget the account of the stand-in: %w", err)
		}
		if err := scope.Queries.DeleteMemberAvatar(ctx, dbgen.DeleteMemberAvatarParams{SpaceID: args.SpaceID, MemberID: standIn.id}); err != nil {
			return fmt.Errorf("remove the stand-in's picture: %w", err)
		}
		return memberShown(ctx, scope, standIn.id)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
