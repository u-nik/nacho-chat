package chat

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A message that forwards another one reaches the other space of a shared conversation with the copy it carries, as text
// only (docs/specification.md 3.27, 3.32): the author is a name there and no member, whoever the text mentions is a name
// as well, and nothing says where the original stands.

// sourceForward is what a message of a shared conversation forwards, as the other space is to show it.
type sourceForward struct {
	author   string
	account  *uuid.UUID
	kind     string
	text     string
	saidAt   time.Time
	label    Label
	via      *string
	withheld []byte
	// cleared: the original is gone. expired: retention took it, which is a matter of the space it stood in: the copy
	// in the other space keeps what it says (docs/specification.md 3.35).
	cleared, expired bool
}

// readSourceForward reads what a message written here forwards, nil if nothing.
func readSourceForward(ctx context.Context, scope *tenant.Scope, link dbgen.SharedConversation, message dbgen.Message) (*sourceForward, error) {
	carried, err := forwardOf(ctx, scope, message.ID)
	if err != nil || carried == nil {
		return nil, err
	}
	source := &sourceForward{
		author: derefString(carried.AuthorName), account: carried.AuthorAccountID, kind: carried.Kind, saidAt: carried.SaidAt,
		label: Label{Name: carried.LabelName, Emoji: carried.LabelEmoji}, via: carried.Via, withheld: carried.Withheld,
	}
	if carried.AuthorID != nil {
		author, err := scope.Queries.GetSharedMemberSource(ctx, dbgen.GetSharedMemberSourceParams{SpaceID: scope.Space.ID, ID: *carried.AuthorID})
		if err != nil {
			return nil, fmt.Errorf("load author of forwarded message: %w", err)
		}
		source.author, source.account = author.Name, author.NamedAccount
	}
	gone, err := scope.Queries.ForwardGone(ctx, dbgen.ForwardGoneParams{SpaceID: scope.Space.ID, MessageID: message.ID})
	if err != nil {
		return nil, fmt.Errorf("look for the original: %w", err)
	}
	if gone {
		source.cleared, source.withheld = true, []byte("[]")
		if source.expired, err = scope.Queries.ForwardExpired(ctx, dbgen.ForwardExpiredParams{SpaceID: scope.Space.ID, MessageID: message.ID}); err != nil {
			return nil, fmt.Errorf("look for why the original is gone: %w", err)
		}
		return source, nil
	}
	texts, err := readTokenTexts(ctx, scope, link, dbgen.Message{ID: message.ID, ConversationID: message.ConversationID, Body: carried.Body})
	if err != nil {
		return nil, err
	}
	for id, text := range texts.members {
		// A name for everybody, also for who takes part in this conversation: the copy speaks to nobody.
		text.outside = true
		texts.members[id] = text
	}
	for id := range texts.channels {
		channel, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: scope.Space.ID, ID: id})
		if err != nil && !isNoRows(err) {
			return nil, fmt.Errorf("load named channel: %w", err)
		}
		if err != nil || channel.Kind != kindPublic {
			// A text that names the private channel it comes from would name the place.
			texts.channels[id] = channelText{name: unknownName}
		}
	}
	source.text = translateText(carried.Body, texts, nil)
	return source, nil
}

// storeForwardCopy stores what the copy of a message of the other space forwards and returns its text.
func storeForwardCopy(ctx context.Context, scope *tenant.Scope, message dbgen.Message, source sourceForward) (carriedText, error) {
	if source.account != nil {
		gone, err := scope.Queries.ListGoneAccounts(ctx, []uuid.UUID{*source.account})
		if err != nil {
			return carriedText{}, fmt.Errorf("look for deleted accounts: %w", err)
		}
		if len(gone) > 0 {
			// Read before the deletion began: the copy does not name them after it (markGone).
			source.author, source.account = "", nil
		}
	}
	_, err := scope.Queries.CreateForward(ctx, dbgen.CreateForwardParams{
		SpaceID: message.SpaceID, MessageID: message.ID, AuthorName: &source.author, AuthorAccountID: source.account,
		Kind: source.kind, Body: source.text, SaidAt: source.saidAt,
		LabelName: source.label.Name, LabelEmoji: source.label.Emoji, Via: source.via, Withheld: source.withheld,
	})
	if err != nil {
		return carriedText{}, fmt.Errorf("store copy of forwarded message: %w", err)
	}
	if !source.cleared {
		return carriedText{body: source.text, via: source.via}, nil
	}
	if _, err := scope.Queries.ClearForward(ctx, dbgen.ClearForwardParams{SpaceID: message.SpaceID, MessageID: message.ID}); err != nil {
		return carriedText{}, fmt.Errorf("clear copy: %w", err)
	}
	return carriedText{}, nil
}

// matchForward makes what the copy of a message forwards match the message of the other space, and reports whether that
// changed anything: the original goes, or a file could not be copied there. What was forwarded on from here goes with the
// original, by a job. The caller holds the message.
func (s *Service) matchForward(ctx context.Context, scope *tenant.Scope, message dbgen.Message, source sourceForward) (bool, error) {
	carried, err := forwardOf(ctx, scope, message.ID)
	if err != nil {
		return false, err
	}
	switch {
	case carried == nil:
		// Copied by a pod that knew nothing of it.
		if _, err := storeForwardCopy(ctx, scope, message, source); err != nil {
			return false, err
		}
	case carried.ClearedAt != nil || source.expired:
		return false, nil
	case source.cleared:
		if err := s.clearCopies(ctx, scope, []uuid.UUID{message.ID}); err != nil {
			return false, err
		}
		return true, s.clearLater(ctx, scope.Tx, ForwardsClearArgs{SpaceID: message.SpaceID, MessageID: &message.ID, FromElsewhere: true})
	case string(source.withheld) == string(carried.Withheld):
		return false, nil
	default:
		err := scope.Queries.SetForwardWithheld(ctx, dbgen.SetForwardWithheldParams{SpaceID: message.SpaceID, MessageID: message.ID, Withheld: source.withheld})
		if err != nil {
			return false, fmt.Errorf("note files left out: %w", err)
		}
	}
	touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: message.SpaceID, ID: message.ID})
	if err != nil {
		return false, fmt.Errorf("count change of message: %w", err)
	}
	return true, s.announceForwards(ctx, scope, []dbgen.Message{touched})
}

// forgetForwardAuthor takes the name of a deleted account out of what messages of the space forward from another one. It
// goes on until none names the account any more, also one that was copied meanwhile.
func (s *Service) forgetForwardAuthor(ctx context.Context, spaceID, accountID uuid.UUID) error {
	for {
		var ids []uuid.UUID
		err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
			var err error
			ids, err = scope.Queries.ListForwardsNaming(ctx, dbgen.ListForwardsNamingParams{SpaceID: spaceID, AccountID: accountID, MaxRows: forwardsBatch})
			if err != nil {
				return fmt.Errorf("list copies that name the account: %w", err)
			}
			if len(ids) == 0 {
				return nil
			}
			held, err := scope.Queries.LockForwardingMessages(ctx, dbgen.LockForwardingMessagesParams{SpaceID: spaceID, Ids: ids})
			if err != nil {
				return fmt.Errorf("lock messages with copies: %w", err)
			}
			changed := make([]dbgen.Message, 0, len(held))
			for _, message := range held {
				if err := scope.Queries.ForgetForwardAuthor(ctx, dbgen.ForgetForwardAuthorParams{SpaceID: spaceID, MessageID: message.ID}); err != nil {
					return fmt.Errorf("take the name out of copy: %w", err)
				}
				touched, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: spaceID, ID: message.ID})
				if err != nil {
					return fmt.Errorf("count change of message: %w", err)
				}
				changed = append(changed, touched)
			}
			return s.announceForwards(ctx, scope, changed)
		})
		if err != nil || len(ids) == 0 {
			return err
		}
	}
}
