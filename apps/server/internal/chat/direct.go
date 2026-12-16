package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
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

// OpenDirectConversation returns the direct conversation of the acting member with the given others and
// creates it if there is none yet. It reports whether it did. A guest opens one only with whom they share a
// conversation already (docs/specification.md 3.3).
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
		// Nobody writes to themselves: a conversation has at least two people in it.
		if slices.Contains(others, scope.Member.ID) {
			return invalidMembers(apierror.FieldInvalid)
		}
		members := append([]uuid.UUID{scope.Member.ID}, others...)
		key := directKey(members)
		existing := func() (bool, error) {
			conversation, err := scope.Queries.GetConversationByDMKey(ctx, dbgen.GetConversationByDMKeyParams{SpaceID: spaceID, DmKey: &key})
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			if err != nil {
				return false, fmt.Errorf("look up direct conversation: %w", err)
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
		if found, err := existing(); found || err != nil {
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
