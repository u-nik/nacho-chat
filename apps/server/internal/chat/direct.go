package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// directKey names a direct conversation by who takes part in it, whatever the order: between the same
// members of a space there is exactly one.
func directKey(members []uuid.UUID) string {
	sorted := slices.Clone(members)
	slices.SortFunc(sorted, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	hash := sha256.New()
	for _, member := range sorted {
		hash.Write(member[:])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func invalidMembers(code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: "memberIds", Code: code}})
}

// openOwnChat gives a person the direct conversation with nobody but themselves in it, unless they have it already.
// Every person has one from the moment they enter the space, and it stays: like any direct conversation, it can be
// neither left nor archived nor deleted (docs/specification.md 3.6). It goes with the account (ForgetOwnChat). The
// caller holds the lock of the space, or is creating it.
func openOwnChat(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID) error {
	key := directKey([]uuid.UUID{memberID})
	_, err := queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: spaceID, DmKey: &key})
	if err == nil {
		return nil
	}
	if !isNoRows(err) {
		return fmt.Errorf("look up own conversation: %w", err)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	conversation, err := queries.CreateConversation(ctx, dbgen.CreateConversationParams{
		SpaceID: spaceID, ID: id, Kind: kindDM, DmKey: &key, CreatedBy: &memberID,
	})
	if err != nil {
		return fmt.Errorf("create own conversation: %w", err)
	}
	_, err = addMember(ctx, queries, &conversation, memberID)
	return err
}

// ForgetOwnChat deletes the direct conversation a member has with nobody but themselves (openOwnChat), with everything
// in it: their account is being deleted, and nobody else ever read it. It needs a transaction of its own, before the
// member leaves the space: the conversation is locked here, and those the member leaves are locked together in the
// order of their IDs (MemberLeaving). The caller holds the lock of the space.
func (s *Service) ForgetOwnChat(ctx context.Context, change Change, memberID uuid.UUID) error {
	key := directKey([]uuid.UUID{memberID})
	own, err := change.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: change.SpaceID, DmKey: &key})
	if isNoRows(err) || (err == nil && own.DeletedAt != nil) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("look up own conversation: %w", err)
	}
	if err := lockDiscarding(ctx, change.Queries, change.SpaceID, []uuid.UUID{own.ID}, false); err != nil {
		return err
	}
	return s.discard(ctx, change.Tx, change.Queries, change.Outbox, change.SpaceID, own.ID)
}

// directCursor is the position in the direct conversations of a member: the last entry of a page and the time of the very
// first one of the walk. What is said after that time stays out of the pages that follow: it would move a conversation
// the reader has not come to yet to the front, where they have already been.
type directCursor struct {
	At     time.Time `json:"t"`
	ID     uuid.UUID `json:"i"`
	Newest time.Time `json:"n"`
}

// ListDirectConversations returns a page of the direct conversations of the acting person, the one in which something was
// said last first, each with the newest message of its history that is not deleted (docs/specification.md 3.6). One
// without a message stands at the time it was created.
func (s *Service) ListDirectConversations(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.DirectConversationList, error) {
	var list openapi.DirectConversationList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any message, behind any id.
	end := time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
	position := directCursor{At: end, ID: uuid.Max, Newest: end}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	for _, at := range []time.Time{position.At, position.Newest} {
		if year := at.Year(); year < 1 || year > 9999 {
			return list, page.InvalidCursor()
		}
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.DirectConversationList{Items: []openapi.DirectConversationEntry{}}
		rows, err := scope.Queries.ListDirectConversations(ctx, dbgen.ListDirectConversationsParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, Until: position.Newest,
			BeforeAt: position.At, BeforeID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list direct conversations: %w", err)
		}
		rows, more := page.Next(rows, size)
		ids := make([]uuid.UUID, 0, len(rows))
		for _, row := range rows {
			if row.MessageID != uuid.Nil {
				ids = append(ids, row.MessageID)
			}
		}
		messages, err := s.latestIn(ctx, scope, ids)
		if err != nil {
			return err
		}
		for _, row := range rows {
			list.Items = append(list.Items, openapi.DirectConversationEntry{ConversationId: row.ConversationID, LastMessage: messages[row.ConversationID]})
		}
		if more {
			// The first page ends the span for the whole walk: what comes while it is being read is not in it either.
			newest := position.Newest
			if newest.Equal(end) {
				newest = rows[0].At
			}
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(directCursor{At: last.At, ID: last.ConversationID, Newest: newest}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// latestIn returns the given messages, one per conversation, as the history of each shows them.
func (s *Service) latestIn(ctx context.Context, scope *tenant.Scope, ids []uuid.UUID) (map[uuid.UUID]*openapi.Message, error) {
	latest := make(map[uuid.UUID]*openapi.Message, len(ids))
	if len(ids) == 0 {
		return latest, nil
	}
	messages, err := scope.Queries.ListMessagesByIDs(ctx, dbgen.ListMessagesByIDsParams{SpaceID: scope.Space.ID, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("load latest messages: %w", err)
	}
	views, err := s.present(ctx, scope, messages)
	if err != nil {
		return nil, err
	}
	placeInHistory(views)
	for i := range views {
		latest[views[i].ConversationId] = &views[i]
	}
	return latest, nil
}

// OpenDirectConversation returns the direct conversation of the acting member with the given others and
// creates it if there is none yet. It reports whether it did. A guest opens one only with whom they share a
// conversation already (docs/specification.md 3.3). A person who names nobody but themselves gets the one they have
// had since they entered the space (openOwnChat); a bot has none.
func (s *Service) OpenDirectConversation(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, body openapi.DirectConversationOpen) (openapi.Conversation, bool, error) {
	others := slices.Clone(body.MemberIds)
	slices.SortFunc(others, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	others = slices.Compact(others)
	switch {
	case len(others) == 0:
		return openapi.Conversation{}, false, invalidMembers(apierror.FieldRequired)
	case len(others) > MaxDirectConversationMembers-1:
		return openapi.Conversation{}, false, invalidMembers(apierror.FieldTooLong)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.Conversation{}, false, err
	}

	var result openapi.Conversation
	var created bool
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result, created = openapi.Conversation{}, false
		// The others are named without oneself, except by a person who wants the conversation with nobody else in it.
		alone := len(others) == 1 && others[0] == scope.Member.ID && !scope.Member.Bot
		if !alone && slices.Contains(others, scope.Member.ID) {
			return invalidMembers(apierror.FieldInvalid)
		}
		external, err := s.directPartnerOutside(ctx, scope, others)
		if err != nil {
			return err
		}
		members := others
		if !alone {
			members = append([]uuid.UUID{scope.Member.ID}, others...)
		}
		key := directKey(members)
		locked := false
		existing := func() (bool, error) {
			conversation, err := scope.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: spaceID, DmKey: &key})
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, fmt.Errorf("look up direct conversation: %w", err)
			}
			if external != nil {
				if !locked {
					// A link starts under the lock of the space only (lockEnding).
					if link, err := activeLink(ctx, scope.Queries, spaceID, conversation.ID); err != nil || link == nil {
						return false, err
					}
				} else if err := s.shareDirect(ctx, scope, conversation.ID, *external); err != nil {
					return false, err
				}
			}
			own, err := membershipOf(ctx, scope.Queries, spaceID, conversation.ID, scope.Member.ID)
			if err != nil {
				return false, err
			}
			result, err = view(ctx, scope, conversation, own)
			return true, err
		}
		// Most calls open a conversation there is; they need no lock.
		if found, err := existing(); found || err != nil {
			return err
		}
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		locked = true
		// The channel shared with the other space may have ended while this waited.
		if external, err = s.directPartnerOutside(ctx, scope, others); err != nil {
			return err
		}
		if found, err := existing(); found || err != nil {
			return err
		}
		if alone {
			if err := openOwnChat(ctx, scope.Queries, spaceID, scope.Member.ID); err != nil {
				return err
			}
			conversationsChanged(scope.Outbox, spaceID, scope.Member.ID)
			created, err = existing()
			return err
		}
		active, err := scope.Queries.CountActiveMembersIn(ctx, dbgen.CountActiveMembersInParams{SpaceID: spaceID, Ids: others})
		if err != nil {
			return fmt.Errorf("check members: %w", err)
		}
		if int(active) != len(others) {
			return invalidMembers(apierror.FieldInvalid)
		}
		// A guest writes only to whom they see; anybody else is as good as not there.
		if !scope.Member.SeesWholeSpace() {
			seen, err := scope.Queries.CountVisibleMembersIn(ctx, dbgen.CountVisibleMembersInParams{SpaceID: spaceID, Ids: others, GuestID: scope.Member.ID})
			if err != nil {
				return fmt.Errorf("check members a guest sees: %w", err)
			}
			if int(seen) != len(others) {
				return invalidMembers(apierror.FieldInvalid)
			}
		}
		kind := kindGroupDM
		if len(members) == 2 {
			kind = kindDM
		}
		conversation, err := scope.Queries.CreateConversation(ctx, dbgen.CreateConversationParams{
			SpaceID: spaceID, ID: id, Kind: kind, DmKey: &key, CreatedBy: &scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("create direct conversation: %w", err)
		}
		for _, member := range members {
			if _, err := addMember(ctx, scope.Queries, &conversation, member); err != nil {
				return err
			}
		}
		if external != nil {
			if err := s.shareDirect(ctx, scope, conversation.ID, *external); err != nil {
				return err
			}
		}
		// A guest in it may now see somebody they did not see before.
		if err := guestsSeeOthers(ctx, scope.Queries, scope.Outbox, conversation); err != nil {
			return err
		}
		for _, member := range members {
			conversationsChanged(scope.Outbox, spaceID, member)
		}
		// A bot that is written to is added to the conversation; whoever opens it joins nothing, it is theirs.
		membersMoved(scope.Outbox, spaceID, id, scope.Member.ID, tenant.MemberJoined, others...)
		own, err := membershipOf(ctx, scope.Queries, spaceID, id, scope.Member.ID)
		if err != nil {
			return err
		}
		created = true
		result, err = view(ctx, scope, conversation, own)
		return err
	})
	return result, created, err
}

// directPartnerOutside returns whom an external member among those somebody wants to write to directly stands for,
// nil if there is none. Writing to the people of another space directly is for a person, one to one, with somebody
// they share a channel with (docs/specification.md 3.27); anything else is a member that is not there to write to.
func (s *Service) directPartnerOutside(ctx context.Context, scope *tenant.Scope, others []uuid.UUID) (*dbgen.ListExternalMembersOfRow, error) {
	externals, err := scope.Queries.ListExternalMembersOf(ctx, dbgen.ListExternalMembersOfParams{SpaceID: scope.Space.ID, MemberIds: others})
	if err != nil {
		return nil, fmt.Errorf("look for external members: %w", err)
	}
	if len(externals) == 0 {
		return nil, nil
	}
	if len(others) != 1 || scope.Member.Bot {
		return nil, invalidMembers(apierror.FieldInvalid)
	}
	external := externals[0]
	shares, err := scope.Queries.SharesSharedChannel(ctx, dbgen.SharesSharedChannelParams{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, ExternalID: external.MemberID, PeerSpaceID: external.PeerSpaceID,
	})
	if err != nil {
		return nil, fmt.Errorf("look for a channel shared with the external member: %w", err)
	}
	if !shares {
		return nil, invalidMembers(apierror.FieldInvalid)
	}
	return &external, nil
}

// shareDirect links a direct message with an external member to its copy in the other space, unless it is linked
// already: a job creates the copy there, or finds the one there is and has this side follow it (SharedDirectWorker).
// The caller holds the lock of the space, which puts two who open it at once in a row.
func (s *Service) shareDirect(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, external dbgen.ListExternalMembersOfRow) error {
	if _, err := scope.Queries.LockConversation(ctx, dbgen.LockConversationParams{SpaceID: scope.Space.ID, ID: conversationID}); err != nil {
		return fmt.Errorf("lock direct conversation: %w", err)
	}
	link, err := activeLink(ctx, scope.Queries, scope.Space.ID, conversationID)
	if err != nil || link != nil {
		return err
	}
	shown, err := scope.Queries.GetMemberRef(ctx, dbgen.GetMemberRefParams{SpaceID: scope.Space.ID, ID: external.MemberID})
	if err != nil {
		return fmt.Errorf("load external member: %w", err)
	}
	peerSpaceName := ""
	if shown.ExternalSpace != nil {
		peerSpaceName = *shown.ExternalSpace
	}
	copyID, err := uuid.NewV7()
	if err != nil {
		return err
	}
	_, err = scope.Queries.StartSharedConversation(ctx, dbgen.StartSharedConversationParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, PeerSpaceID: external.PeerSpaceID, PeerConversationID: copyID,
		PeerSpaceName: peerSpaceName, Origin: true,
	})
	if err != nil {
		return fmt.Errorf("link direct conversation: %w", err)
	}
	direct := SharedDirectArgs{
		SpaceID: external.PeerSpaceID, ConversationID: copyID, MemberID: external.PeerMemberID,
		PeerSpaceID: scope.Space.ID, PeerConversationID: conversationID, PeerMemberID: scope.Member.ID, PeerSpaceName: scope.Space.Name,
	}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, direct, nil); err != nil {
		return fmt.Errorf("queue copy of direct conversation: %w", err)
	}
	return nil
}
