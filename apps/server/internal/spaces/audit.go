package spaces

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// AuditFilter narrows the audit log: to some actions, to what one member did, to a time span. Since
// includes its moment and Until excludes it, as in the search.
type AuditFilter struct {
	Actions []string
	Actor   *uuid.UUID
	Since   *time.Time
	Until   *time.Time
}

// auditActionCode is how an action is spelled. One this server does not know matches nothing: a newer client
// asks for it during a rollout, and its filter must not fail on the older pod.
var auditActionCode = regexp.MustCompile(`^[a-z][a-z_]*\.[a-z][a-z_]*$`)

const (
	maxAuditActionLength = 64
	maxAuditActions      = 50
)

// auditCursor is the position of the last entry of a page: the log is ordered by time and then by id.
type auditCursor struct {
	At *time.Time `json:"t"`
	ID uuid.UUID  `json:"i"`
}

// ListAuditEvents returns a page of the audit log of a space, the newest entry first (docs/specification.md
// 3.15). Only owners read it, like the export that contains it as well. Reading it is not recorded.
func (s *Service) ListAuditEvents(ctx context.Context, actor Actor, spaceID uuid.UUID, filter AuditFilter, cursor *string, limit *int) (openapi.AuditEventList, error) {
	var list openapi.AuditEventList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	fields := &validate.Fields{}
	actions := []string{}
	seen := map[string]bool{}
	for _, action := range filter.Actions {
		if len(filter.Actions) > maxAuditActions || len(action) > maxAuditActionLength || !auditActionCode.MatchString(action) {
			fields.Add("action", apierror.FieldInvalid)
			break
		}
		if !seen[action] {
			seen[action] = true
			actions = append(actions, action)
		}
	}
	if !validate.Storable(filter.Since) {
		fields.Add("since", apierror.FieldInvalid)
	}
	if !validate.Storable(filter.Until) {
		fields.Add("until", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return list, err
	}
	var position auditCursor
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	if cursor != nil && *cursor != "" && (position.At == nil || !validate.Storable(position.At)) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, actor.Principal(), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.AuditEventList{Items: []openapi.AuditEvent{}}
		if !scope.Member.Can(authz.ReadAuditLog) {
			return apierror.Forbidden()
		}
		rows, err := scope.Queries.ListAuditEvents(ctx, dbgen.ListAuditEventsParams{
			SpaceID:  spaceID,
			BeforeAt: position.At,
			BeforeID: position.ID,
			Actions:  actions,
			ActorID:  filter.Actor,
			Since:    filter.Since,
			Until:    filter.Until,
			MaxRows:  int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list audit events: %w", err)
		}
		rows, more := page.Next(rows, size)
		if list.Items, err = presentAuditEvents(ctx, scope, rows); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(auditCursor{At: &last.CreatedAt, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// auditEntry is an entry of the log as it was read, with what its data names by id.
type auditEntry struct {
	row     dbgen.ListAuditEventsRow
	data    map[string]any
	related []auditRef
}

type auditRef struct {
	kind string
	id   uuid.UUID
}

// presentAuditEvents shows a page of the log to the member of scope: the members and objects it names,
// with their names as they are now, as far as the member may see them.
func presentAuditEvents(ctx context.Context, scope *tenant.Scope, rows []dbgen.ListAuditEventsRow) ([]openapi.AuditEvent, error) {
	entries := make([]auditEntry, len(rows))
	wanted := map[string]map[uuid.UUID]bool{}
	want := func(kind string, id uuid.UUID) {
		if wanted[kind] == nil {
			wanted[kind] = map[uuid.UUID]bool{}
		}
		wanted[kind][id] = true
	}
	for i, row := range rows {
		data := map[string]any{}
		if err := json.Unmarshal(row.Data, &data); err != nil {
			return nil, fmt.Errorf("read audit event: %w", err)
		}
		entry := auditEntry{row: row, data: data, related: []auditRef{}}
		if row.ActorID != nil {
			want(audit.TargetMember, *row.ActorID)
		}
		if row.TargetID != nil {
			want(row.TargetType, *row.TargetID)
		}
		for _, reference := range audit.References {
			text, ok := data[reference.Key].(string)
			if !ok {
				continue
			}
			id, err := uuid.Parse(text)
			if err != nil {
				continue
			}
			want(reference.Kind, id)
			entry.related = append(entry.related, auditRef{kind: reference.Kind, id: id})
		}
		entries[i] = entry
	}
	names, err := lookUpAuditObjects(ctx, scope, wanted)
	if err != nil {
		return nil, err
	}
	events := make([]openapi.AuditEvent, len(entries))
	for i, entry := range entries {
		row := entry.row
		event := openapi.AuditEvent{
			Id: row.ID, Action: openapi.AuditAction(row.Action), Data: entry.data, CreatedAt: row.CreatedAt,
			Related: make([]openapi.AuditObject, 0, len(entry.related)),
		}
		if row.ActorID != nil {
			actor := names.object(audit.TargetMember, *row.ActorID)
			event.Actor = &actor
		}
		if row.TargetID != nil && row.TargetType != "" {
			target := names.object(row.TargetType, *row.TargetID)
			event.Target = &target
		}
		for _, ref := range entry.related {
			event.Related = append(event.Related, names.object(ref.kind, ref.id))
		}
		events[i] = event
	}
	return events, nil
}

// auditObjects are the members and objects of a page of the log that still exist and that the reader may
// see, keyed by kind and id.
type auditObjects map[string]map[uuid.UUID]openapi.AuditObject

func (o auditObjects) object(kind string, id uuid.UUID) openapi.AuditObject {
	if found, ok := o[kind][id]; ok {
		return found
	}
	return openapi.AuditObject{Type: openapi.AuditObjectType(kind), Id: id}
}

func (o auditObjects) add(object openapi.AuditObject) {
	kind := string(object.Type)
	if o[kind] == nil {
		o[kind] = map[uuid.UUID]openapi.AuditObject{}
	}
	o[kind][object.Id] = object
}

func ids(set map[uuid.UUID]bool) []uuid.UUID {
	list := make([]uuid.UUID, 0, len(set))
	for id := range set {
		list = append(list, id)
	}
	return list
}

// lookUpAuditObjects reads the members and objects of a page of the log as they are now. Whatever no longer
// exists or the reader may not see is left out: a conversation as everywhere else (chat.SeesConversation),
// a message and a file with the conversation they are in. A file before it is sent is its uploader's alone.
func lookUpAuditObjects(ctx context.Context, scope *tenant.Scope, wanted map[string]map[uuid.UUID]bool) (auditObjects, error) {
	queries, spaceID, reader := scope.Queries, scope.Space.ID, scope.Member.ID
	found := auditObjects{}
	named := func(name string) *string { return &name }

	if wanted[audit.TargetSpace][spaceID] {
		found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetSpace), Id: spaceID, Name: named(scope.Space.Name)})
	}

	// Messages and files first: whether they can be seen depends on their conversation.
	conversations := map[uuid.UUID]bool{}
	for id := range wanted[audit.TargetConversation] {
		conversations[id] = true
	}
	var messages []dbgen.ListAuditMessagesRow
	if len(wanted[audit.TargetMessage]) > 0 {
		var err error
		messages, err = queries.ListAuditMessages(ctx, dbgen.ListAuditMessagesParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetMessage])})
		if err != nil {
			return nil, fmt.Errorf("list messages of the audit log: %w", err)
		}
		for _, message := range messages {
			conversations[message.ConversationID] = true
		}
	}
	var files []dbgen.ListAuditFilesRow
	if len(wanted[audit.TargetFile]) > 0 {
		var err error
		files, err = queries.ListAuditFiles(ctx, dbgen.ListAuditFilesParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetFile])})
		if err != nil {
			return nil, fmt.Errorf("list files of the audit log: %w", err)
		}
		for _, file := range files {
			if file.ConversationID != nil {
				conversations[*file.ConversationID] = true
			}
		}
	}

	visible := map[uuid.UUID]bool{}
	if len(conversations) > 0 {
		rows, err := queries.ListAuditConversations(ctx, dbgen.ListAuditConversationsParams{SpaceID: spaceID, MemberID: reader, Ids: ids(conversations)})
		if err != nil {
			return nil, fmt.Errorf("list conversations of the audit log: %w", err)
		}
		for _, row := range rows {
			if row.DeletedAt != nil || !chat.SeesConversation(scope.Member, row.Kind, row.Joined) {
				continue
			}
			visible[row.ID] = true
			if !wanted[audit.TargetConversation][row.ID] {
				continue
			}
			// A direct conversation has no name of its own: the client knows whom it is with.
			name := ""
			if row.Name != nil {
				name = *row.Name
			}
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetConversation), Id: row.ID, Name: &name})
		}
	}
	for _, message := range messages {
		if !visible[message.ConversationID] {
			continue
		}
		conversation := message.ConversationID
		found.add(openapi.AuditObject{
			Type: openapi.AuditObjectType(audit.TargetMessage), Id: message.ID, Name: named(""), ConversationId: &conversation,
		})
	}
	for _, file := range files {
		if file.DeletedAt != nil || file.ConversationID == nil || !visible[*file.ConversationID] ||
			(file.MessageID == nil && file.UploaderID != reader) {
			continue
		}
		found.add(openapi.AuditObject{
			Type: openapi.AuditObjectType(audit.TargetFile), Id: file.ID, Name: named(file.Name),
			ConversationId: file.ConversationID, MessageId: file.MessageID,
		})
	}

	if len(wanted[audit.TargetMember]) > 0 {
		rows, err := queries.ListAuditMembers(ctx, dbgen.ListAuditMembersParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetMember])})
		if err != nil {
			return nil, fmt.Errorf("list members of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{
				Type: openapi.AuditObjectType(audit.TargetMember), Id: row.ID, Name: named(memberName(row.DisplayName, row.AccountName)),
			})
		}
	}
	if len(wanted[audit.TargetGroup]) > 0 {
		rows, err := queries.ListAuditGroups(ctx, dbgen.ListAuditGroupsParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetGroup])})
		if err != nil {
			return nil, fmt.Errorf("list groups of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetGroup), Id: row.ID, Name: named(row.Handle)})
		}
	}
	if len(wanted[audit.TargetRole]) > 0 {
		rows, err := queries.ListAuditRoles(ctx, dbgen.ListAuditRolesParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetRole])})
		if err != nil {
			return nil, fmt.Errorf("list roles of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetRole), Id: row.ID, Name: named(row.Name)})
		}
	}
	if len(wanted[audit.TargetToken]) > 0 {
		rows, err := queries.ListAuditTokens(ctx, dbgen.ListAuditTokensParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetToken])})
		if err != nil {
			return nil, fmt.Errorf("list tokens of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetToken), Id: row.ID, Name: named(row.Name)})
		}
	}
	if len(wanted[audit.TargetWorkflow]) > 0 {
		// Every workflow shows itself to whoever manages bots, and by its name to whoever may read what the log says of it.
		rows, err := queries.ListAuditWorkflows(ctx, dbgen.ListAuditWorkflowsParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetWorkflow])})
		if err != nil {
			return nil, fmt.Errorf("list workflows of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetWorkflow), Id: row.ID, Name: named(row.Name)})
		}
	}
	if len(wanted[audit.TargetEmoji]) > 0 {
		// A removed emoji keeps its name until nothing refers to it any more and it is deleted.
		rows, err := queries.ListAuditCustomEmoji(ctx, dbgen.ListAuditCustomEmojiParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetEmoji])})
		if err != nil {
			return nil, fmt.Errorf("list emoji of the audit log: %w", err)
		}
		for _, row := range rows {
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetEmoji), Id: row.ID, Name: named(row.Name)})
		}
	}
	if len(wanted[audit.TargetDomain]) > 0 {
		// A space has few of them. A removed one is named by its entries alone, in data.
		rows, err := queries.ListSpaceDomains(ctx, spaceID)
		if err != nil {
			return nil, fmt.Errorf("list domains of the audit log: %w", err)
		}
		for _, row := range rows {
			if wanted[audit.TargetDomain][row.ID] {
				found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetDomain), Id: row.ID, Name: named(row.Display)})
			}
		}
	}
	if len(wanted[audit.TargetInvitation]) > 0 {
		rows, err := queries.ListAuditInvitations(ctx, dbgen.ListAuditInvitationsParams{SpaceID: spaceID, Ids: ids(wanted[audit.TargetInvitation])})
		if err != nil {
			return nil, fmt.Errorf("list invitations of the audit log: %w", err)
		}
		// An address appears only while its invitation is open, as in the list of invitations: a used one
		// would tie a member to it, even after their account is deleted and the member is anonymous.
		for _, row := range rows {
			if row.Kind == "email" && !row.Open {
				continue
			}
			found.add(openapi.AuditObject{Type: openapi.AuditObjectType(audit.TargetInvitation), Id: row.ID, Name: named(row.Email)})
		}
	}
	return found, nil
}
