package chat

import (
	"context"
	"fmt"
	"net/url"
	"slices"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The links below the header of a conversation (docs/specification.md 3.33). Every member of the conversation changes
// them, whoever added them. A change locks the conversation, under which the limit is counted; positions are kept as 0
// to n-1 and rewritten whole when a link moves or goes, since a conversation has few. A link posts nothing, notifies
// nobody and stands in no history: the conversation hears only that its links are different now.

// conversationLinksChanged tells the conversation that its links are different now; the event carries nothing, the
// browser loads the list (docs/specification.md 5.8).
func conversationLinksChanged(scope *tenant.Scope, conversationID uuid.UUID) {
	scope.Emit(events.ToConversation(scope.Space.ID, conversationID), openapi.ConversationLinksChangedEvent{
		Type: openapi.ConversationLinksChanged, SpaceId: scope.Space.ID, ConversationId: conversationID,
	})
}

// linkAddress checks where a link leads: to a page with http or https, as a message links to it. Sign-in details in the
// address would be shown to everybody in the conversation, and they disguise the host. Nothing is asked of the address.
func linkAddress(fields *validate.Fields, raw string) string {
	refused := len(fields.Errors())
	value := fields.Line("url", raw, 1, MaxLinkURLLength)
	if len(fields.Errors()) == refused && !leadsToPage(value) {
		fields.Add("url", apierror.FieldInvalid)
	}
	return value
}

func leadsToPage(value string) bool {
	address, err := url.Parse(value)
	if err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.User != nil || address.Opaque != "" {
		return false
	}
	host, ok := outbound.ASCIIHost(address.Hostname())
	return ok && host != ""
}

func conversationLinkView(link dbgen.ConversationLink) openapi.ConversationLink {
	view := openapi.ConversationLink{
		Id: link.ID, Etag: etag.Of(link.Version), Title: link.Title, Url: link.Url, CreatedBy: link.CreatedBy, CreatedAt: link.CreatedAt,
	}
	if link.Emoji != "" {
		view.Emoji = &link.Emoji
	}
	return view
}

// ConversationLinksOf returns the links of a conversation in their order: for the list and for the export of the space.
func ConversationLinksOf(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) ([]openapi.ConversationLink, error) {
	rows, err := linkRows(ctx, scope, conversationID)
	if err != nil {
		return nil, err
	}
	views := make([]openapi.ConversationLink, 0, len(rows))
	for _, row := range rows {
		views = append(views, conversationLinkView(row))
	}
	return views, nil
}

func linkRows(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID) ([]dbgen.ConversationLink, error) {
	rows, err := scope.Queries.ListConversationLinks(ctx, dbgen.ListConversationLinksParams{SpaceID: scope.Space.ID, ConversationID: conversationID})
	if err != nil {
		return nil, fmt.Errorf("list links of conversation: %w", err)
	}
	return rows, nil
}

func linkIDs(rows []dbgen.ConversationLink) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	return ids
}

// linkOf returns a link of the conversation; one of another conversation is not there.
func linkOf(ctx context.Context, scope *tenant.Scope, conversationID, linkID uuid.UUID) (dbgen.ConversationLink, error) {
	link, err := scope.Queries.GetConversationLink(ctx, dbgen.GetConversationLinkParams{
		SpaceID: scope.Space.ID, ConversationID: conversationID, ID: linkID,
	})
	if isNoRows(err) {
		return link, apierror.NotFound()
	}
	if err != nil {
		return link, fmt.Errorf("load link of conversation: %w", err)
	}
	return link, nil
}

// orderLinks numbers the links of a conversation in the order of ids.
func orderLinks(ctx context.Context, scope *tenant.Scope, conversationID uuid.UUID, ids []uuid.UUID) error {
	err := scope.Queries.OrderConversationLinks(ctx, dbgen.OrderConversationLinksParams{SpaceID: scope.Space.ID, ConversationID: conversationID, Ids: ids})
	if err != nil {
		return fmt.Errorf("order links of conversation: %w", err)
	}
	return nil
}

// changeLinks runs change on the links of a conversation the acting member may post in, which it holds until the
// transaction ends, and tells the conversation if change changed something.
func (s *Service) changeLinks(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, change func(scope *tenant.Scope) (changed bool, err error)) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if err := checkPosting(ctx, scope, conversation, false); err != nil {
			return err
		}
		changed, err := change(scope)
		if err != nil {
			return err
		}
		if changed {
			conversationLinksChanged(scope, conversationID)
		}
		return nil
	})
}

// ListConversationLinks returns the links of a conversation the member belongs to, in their order. At most
// MaxLinksPerConversation: no pages.
func (s *Service) ListConversationLinks(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) (openapi.ConversationLinkList, error) {
	var list openapi.ConversationLinkList
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		var err error
		list.Items, err = ConversationLinksOf(ctx, scope, conversationID)
		return err
	})
	return list, err
}

// GetConversationLink returns a link of a conversation the member belongs to.
func (s *Service) GetConversationLink(ctx context.Context, who tenant.Principal, spaceID, conversationID, linkID uuid.UUID) (openapi.ConversationLink, error) {
	var view openapi.ConversationLink
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if _, err := readable(ctx, scope, conversationID); err != nil {
			return err
		}
		link, err := linkOf(ctx, scope, conversationID, linkID)
		if err != nil {
			return err
		}
		view = conversationLinkView(link)
		return nil
	})
	return view, err
}

// CreateConversationLink adds a link after the others of the conversation.
func (s *Service) CreateConversationLink(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.ConversationLinkCreate) (openapi.ConversationLink, error) {
	fields := &validate.Fields{}
	title := fields.Line("title", body.Title, 1, MaxLinkTitleLength)
	address := linkAddress(fields, body.Url)
	emoji := ""
	if body.Emoji != nil {
		emoji = fields.Emoji("emoji", *body.Emoji)
	}
	if err := fields.Err(); err != nil {
		return openapi.ConversationLink{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return openapi.ConversationLink{}, err
	}
	var view openapi.ConversationLink
	err = s.changeLinks(ctx, who, spaceID, conversationID, func(scope *tenant.Scope) (bool, error) {
		links, err := linkRows(ctx, scope, conversationID)
		if err != nil {
			return false, err
		}
		if len(links) >= MaxLinksPerConversation {
			return false, apierror.LimitReached(fmt.Sprintf("a conversation has at most %d links", MaxLinksPerConversation))
		}
		position := int32(0)
		if len(links) > 0 {
			position = links[len(links)-1].Position + 1
		}
		link, err := scope.Queries.CreateConversationLink(ctx, dbgen.CreateConversationLinkParams{
			SpaceID: spaceID, ID: id, ConversationID: conversationID, Title: title, Url: address, Emoji: emoji,
			Position: position, CreatedBy: scope.Member.ID,
		})
		if err != nil {
			return false, fmt.Errorf("store link of conversation: %w", err)
		}
		view = conversationLinkView(link)
		return true, nil
	})
	return view, err
}

// UpdateConversationLink changes what the body names of a link, based on the version ifMatch names. Nothing different is
// no change, and nobody hears of it.
func (s *Service) UpdateConversationLink(ctx context.Context, who tenant.Principal, spaceID, conversationID, linkID uuid.UUID, ifMatch *string, body openapi.ConversationLinkUpdate) (openapi.ConversationLink, error) {
	fields := &validate.Fields{}
	var title, address, emoji string
	if body.Title != nil {
		title = fields.Line("title", *body.Title, 1, MaxLinkTitleLength)
	}
	if body.Url != nil {
		address = linkAddress(fields, *body.Url)
	}
	if body.Emoji != nil {
		emoji = fields.Emoji("emoji", *body.Emoji)
	}
	if err := fields.Err(); err != nil {
		return openapi.ConversationLink{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.ConversationLink{}, err
	}
	var view openapi.ConversationLink
	err = s.changeLinks(ctx, who, spaceID, conversationID, func(scope *tenant.Scope) (bool, error) {
		link, err := linkOf(ctx, scope, conversationID, linkID)
		if err != nil {
			return false, err
		}
		if link.Version != version {
			return false, apierror.PreconditionFailed()
		}
		next := dbgen.UpdateConversationLinkParams{
			SpaceID: spaceID, ConversationID: conversationID, ID: linkID, Title: link.Title, Url: link.Url, Emoji: link.Emoji,
		}
		if body.Title != nil {
			next.Title = title
		}
		if body.Url != nil {
			next.Url = address
		}
		if body.Emoji != nil {
			next.Emoji = emoji
		}
		changed := next.Title != link.Title || next.Url != link.Url || next.Emoji != link.Emoji
		if changed {
			if link, err = scope.Queries.UpdateConversationLink(ctx, next); err != nil {
				return false, fmt.Errorf("update link of conversation: %w", err)
			}
		}
		view = conversationLinkView(link)
		return changed, nil
	})
	return view, err
}

// PutConversationLinkPosition moves a link among those of its conversation, without a position to the end, and returns all
// of them in their new order.
// The last word wins: the order is not part of what a form saves, so the version of the link stays.
func (s *Service) PutConversationLinkPosition(ctx context.Context, who tenant.Principal, spaceID, conversationID, linkID uuid.UUID, position *int) (openapi.ConversationLinkList, error) {
	var list openapi.ConversationLinkList
	if position != nil && *position < 0 {
		return list, invalidField("position", apierror.FieldInvalid)
	}
	err := s.changeLinks(ctx, who, spaceID, conversationID, func(scope *tenant.Scope) (bool, error) {
		rows, err := linkRows(ctx, scope, conversationID)
		if err != nil {
			return false, err
		}
		ids := linkIDs(rows)
		if !slices.Contains(ids, linkID) {
			return false, apierror.NotFound()
		}
		next := placed(ids, linkID, position)
		changed := !slices.Equal(next, ids)
		if changed {
			if err := orderLinks(ctx, scope, conversationID, next); err != nil {
				return false, err
			}
		}
		list.Items, err = ConversationLinksOf(ctx, scope, conversationID)
		return changed, err
	})
	return list, err
}

// DeleteConversationLink removes a link, whoever added it.
func (s *Service) DeleteConversationLink(ctx context.Context, who tenant.Principal, spaceID, conversationID, linkID uuid.UUID) error {
	return s.changeLinks(ctx, who, spaceID, conversationID, func(scope *tenant.Scope) (bool, error) {
		removed, err := scope.Queries.DeleteConversationLink(ctx, dbgen.DeleteConversationLinkParams{
			SpaceID: spaceID, ConversationID: conversationID, ID: linkID,
		})
		if err != nil {
			return false, fmt.Errorf("remove link of conversation: %w", err)
		}
		if removed == 0 {
			return false, apierror.NotFound()
		}
		rows, err := linkRows(ctx, scope, conversationID)
		if err != nil {
			return false, err
		}
		return true, orderLinks(ctx, scope, conversationID, linkIDs(rows))
	})
}
