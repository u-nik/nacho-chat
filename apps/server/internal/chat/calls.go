package chat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Audio and video calls (docs/specification.md 3.29, 5.15). A call belongs to a conversation, which runs one at a time;
// the media server carries what is said and shown. api decides who may join and hands out a token for the room of the
// call alone, whose name the server derives from Space, conversation and call, never the client. The media server
// reports who joins and leaves, signed, to the internal port of api (CallEvent); a job of worker compares that with
// the room every minute and takes out whoever may no longer be there (CallCheckArgs), one more takes somebody out
// at once when they leave the conversation or the Space, or when the session they joined with ends (CallLeaveArgs),
// and one closes the room of a call whose channel is deleted (CallCloseArgs). The entry of the call in the history is a
// message of the kind `call`, written when it starts in the name of who started it, so that a direct message rings
// through the notifications like a message, and changed when it ends.
//
// Starting locks the conversation, as sending does; every later change of a call locks the call and then its message
// (conversation, call, message). Deleting a channel ends its call after the conversation and touches no message: the
// purge, which locks the messages and then reaches the call through the cascade, finds it ended, and nothing locks an
// ended call and then its message.

// QueueCalls is the queue of the jobs of calls: a worker of the release before calls does not work it, so it takes
// none of them and fails none as unknown during a rollout; they wait for a new worker.
const QueueCalls = "calls"

const (
	// callCheckInterval is how often worker compares a running call with its room.
	callCheckInterval = time.Minute
	// callEmptyGrace is how long a call runs with nobody in its room before the comparison ends it: for the first
	// person to join, and for people to join again after the media server lost them. The report of the room's end,
	// which ends a call at once, may get lost.
	callEmptyGrace = 2 * time.Minute
	callAttempts   = 10
	// callJobTimeout bounds one run of a job of calls: a request to the media server takes up to five seconds, and the
	// comparison makes one for everybody it takes out; whoever is left has their turn at the next. Short enough that
	// the queue takes a job up again soon after its pod died (docs/specification.md 5.9).
	callJobTimeout = 2 * time.Minute
)

// errMedia marks a failure of the media server. The metric of its requests and its alert report it, so a job that
// fails with it logs no warning every minute.
var errMedia = errors.New("the media server failed")

// Media is the media server, as the service needs it (media.Server).
type Media interface {
	URL() string
	Token(grant media.Grant) (string, time.Time, error)
	Participants(ctx context.Context, room string) ([]media.Participant, error)
	Remove(ctx context.Context, room, identity string) error
	Close(ctx context.Context, room string) error
}

// UseMedia switches calls on: server is the media server, maxPeople how many people may be in one call at once.
func (s *Service) UseMedia(server Media, maxPeople int) {
	s.media = server
	s.maxCallPeople = maxPeople
}

// roomOf is the name of the room of a call at the media server.
func roomOf(spaceID, conversationID, callID uuid.UUID) string {
	return spaceID.String() + "." + conversationID.String() + "." + callID.String()
}

// parseRoom reads what roomOf wrote.
func parseRoom(name string) (spaceID, conversationID, callID uuid.UUID, ok bool) {
	parts := strings.Split(name, ".")
	if len(parts) != 3 {
		return uuid.Nil, uuid.Nil, uuid.Nil, false
	}
	var ids [3]uuid.UUID
	for i, part := range parts {
		id, err := uuid.Parse(part)
		if err != nil || id.String() != part {
			return uuid.Nil, uuid.Nil, uuid.Nil, false
		}
		ids[i] = id
	}
	return ids[0], ids[1], ids[2], true
}

// shownCall is what a call shows, from any of the queries that read one.
type shownCall struct {
	id, conversationID, messageID uuid.UUID
	startedWith                   string
	startedAt                     time.Time
	endedAt                       *time.Time
	present                       []uuid.UUID
	people                        int32
}

func callView(call shownCall, members map[uuid.UUID]openapi.MemberRef) openapi.Call {
	startedWith := openapi.CallStart(call.startedWith)
	view := openapi.Call{
		Id: call.id, ConversationId: call.conversationID, MessageId: call.messageID, StartedWith: &startedWith, StartedAt: call.startedAt,
		EndedAt: call.endedAt, People: int(call.people), Present: []openapi.MemberRef{},
	}
	if call.endedAt != nil {
		return view
	}
	for _, id := range call.present {
		if member, ok := members[id]; ok {
			view.Present = append(view.Present, member)
		}
	}
	return view
}

// presentCalls shows calls, with the names of who is in them.
func presentCalls(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, calls []shownCall) ([]openapi.Call, error) {
	var ids []uuid.UUID
	for _, call := range calls {
		for _, id := range call.present {
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	members := map[uuid.UUID]openapi.MemberRef{}
	if len(ids) > 0 {
		rows, err := queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: spaceID, Ids: ids})
		if err != nil {
			return nil, fmt.Errorf("load members of calls: %w", err)
		}
		// Whoever is in a call belongs to its conversation: everybody there sees them, a guest as well.
		for _, row := range rows {
			members[row.ID] = memberRef(spaceID, row.ID, row.Kind, row.Name, row.Status, row.Role, row.AvatarID, row.ExternalSpace)
		}
	}
	views := make([]openapi.Call, 0, len(calls))
	for _, call := range calls {
		views = append(views, callView(call, members))
	}
	return views, nil
}

// showCall shows one call as it is now.
func showCall(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, conversationID uuid.UUID, callID uuid.UUID) (openapi.Call, error) {
	rows, err := queries.ListRunningCallsOfConversations(ctx, dbgen.ListRunningCallsOfConversationsParams{
		SpaceID: spaceID, ConversationIds: []uuid.UUID{conversationID},
	})
	if err != nil {
		return openapi.Call{}, fmt.Errorf("load call: %w", err)
	}
	for _, row := range rows {
		if row.ID != callID {
			continue
		}
		views, err := presentCalls(ctx, queries, spaceID, []shownCall{{
			id: row.ID, conversationID: row.ConversationID, messageID: row.MessageID, startedWith: row.StartedWith, startedAt: row.StartedAt,
			endedAt: row.EndedAt, present: row.Present, people: row.People,
		}})
		if err != nil {
			return openapi.Call{}, err
		}
		return views[0], nil
	}
	return openapi.Call{}, apierror.CallEnded()
}

// annotateCalls adds the running call to the conversations the reader belongs to.
func annotateCalls(ctx context.Context, queries *dbgen.Queries, spaceID uuid.UUID, views []openapi.Conversation) error {
	ids := make([]uuid.UUID, 0, len(views))
	for _, view := range views {
		if view.Membership != nil {
			ids = append(ids, view.Id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := queries.ListRunningCallsOfConversations(ctx, dbgen.ListRunningCallsOfConversationsParams{SpaceID: spaceID, ConversationIds: ids})
	if err != nil {
		return fmt.Errorf("load calls of conversations: %w", err)
	}
	if len(rows) == 0 {
		return nil
	}
	calls := make([]shownCall, 0, len(rows))
	for _, row := range rows {
		calls = append(calls, shownCall{
			id: row.ID, conversationID: row.ConversationID, messageID: row.MessageID, startedWith: row.StartedWith, startedAt: row.StartedAt,
			endedAt: row.EndedAt, present: row.Present, people: row.People,
		})
	}
	shown, err := presentCalls(ctx, queries, spaceID, calls)
	if err != nil {
		return err
	}
	byConversation := make(map[uuid.UUID]openapi.Call, len(shown))
	for _, call := range shown {
		byConversation[call.ConversationId] = call
	}
	for i := range views {
		if call, ok := byConversation[views[i].Id]; ok && views[i].Membership != nil {
			views[i].Call = &call
		}
	}
	return nil
}

// callsOfMessages loads the calls whose entries in the history are among messages; nothing without one.
func callsOfMessages(ctx context.Context, scope *tenant.Scope, messages []dbgen.Message) (map[uuid.UUID]shownCall, error) {
	var ids []uuid.UUID
	for _, message := range messages {
		if message.Kind == string(openapi.CallEntry) {
			ids = append(ids, message.ID)
		}
	}
	found := map[uuid.UUID]shownCall{}
	if len(ids) == 0 {
		return found, nil
	}
	rows, err := scope.Queries.ListCallsOfMessages(ctx, dbgen.ListCallsOfMessagesParams{SpaceID: scope.Space.ID, MessageIds: ids})
	if err != nil {
		return nil, fmt.Errorf("load calls of messages: %w", err)
	}
	for _, row := range rows {
		found[row.MessageID] = shownCall{
			id: row.ID, conversationID: row.ConversationID, messageID: row.MessageID, startedWith: row.StartedWith, startedAt: row.StartedAt,
			endedAt: row.EndedAt, present: row.Present, people: row.People,
		}
	}
	return found, nil
}

// callChanged tells the conversation that its call changed.
func callChanged(scope *tenant.Scope, conversationID, callID uuid.UUID) {
	scope.Emit(events.ToConversation(scope.Space.ID, conversationID), openapi.CallChangedEvent{
		Type: openapi.CallChanged, SpaceId: scope.Space.ID, ConversationId: conversationID, CallId: callID,
	})
}

// isShared reports whether the conversation is shared with another Space now.
func isShared(ctx context.Context, queries *dbgen.Queries, spaceID, conversationID uuid.UUID) (bool, error) {
	rows, err := queries.ListSharedConversationsAmong(ctx, dbgen.ListSharedConversationsAmongParams{
		SpaceID: spaceID, ConversationIds: []uuid.UUID{conversationID},
	})
	if err != nil {
		return false, fmt.Errorf("load link of conversation: %w", err)
	}
	return len(rows) > 0, nil
}

// StartCall starts a call in the conversation, or returns the one that runs there as it began; created says which.
func (s *Service) StartCall(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, given openapi.NewCall) (openapi.Call, bool, error) {
	if s.media == nil {
		return openapi.Call{}, false, apierror.CallsOff()
	}
	startedWith := openapi.Voice
	if given.StartedWith != nil {
		startedWith = *given.StartedWith
	}
	var fields validate.Fields
	if !startedWith.Valid() {
		fields.Add("startedWith", apierror.FieldInvalid)
	}
	if err := fields.Err(); err != nil {
		return openapi.Call{}, false, err
	}
	var result openapi.Call
	var created bool
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		created = false
		// The lock on the conversation puts starts in a row: a second one finds the first.
		conversation, err := writable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		shared, err := isShared(ctx, scope.Queries, spaceID, conversationID)
		if err != nil {
			return err
		}
		if shared {
			return apierror.ChannelShared()
		}
		running, err := scope.Queries.GetRunningCall(ctx, dbgen.GetRunningCallParams{SpaceID: spaceID, ConversationID: conversationID})
		if err == nil {
			result, err = showCall(ctx, scope.Queries, spaceID, conversationID, running.ID)
			return err
		}
		if !isNoRows(err) {
			return fmt.Errorf("look up running call: %w", err)
		}
		// A new call writes an entry into the history; the one that runs is open to every member.
		if err := checkPosting(ctx, scope, conversation, false); err != nil {
			return err
		}
		callID, err := uuid.NewV7()
		if err != nil {
			return err
		}
		message, err := s.callEntry(ctx, scope, conversationID, callID)
		if err != nil {
			return err
		}
		call, err := scope.Queries.CreateCall(ctx, dbgen.CreateCallParams{
			SpaceID: spaceID, ID: callID, ConversationID: conversationID, MessageID: message.ID, StartedBy: scope.Member.ID,
			StartedWith: string(startedWith),
		})
		if err != nil {
			return fmt.Errorf("store call: %w", err)
		}
		// From now on worker watches the room, until the call has ended.
		check := CallCheckArgs{SpaceID: spaceID, CallID: call.ID}
		if _, err := s.jobs.InsertTx(ctx, scope.Tx, check, &river.InsertOpts{ScheduledAt: s.now().Add(callCheckInterval)}); err != nil {
			return fmt.Errorf("queue check of call: %w", err)
		}
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		// Bots and workflows hear nothing of it: the entry carries no text (docs/specification.md 3.26).
		if err := s.emitMessage(ctx, scope, openapi.MessageCreated, shown, messageChange{}); err != nil {
			return err
		}
		callChanged(scope, conversationID, call.ID)
		result = callView(shownCall{
			id: call.ID, conversationID: conversationID, messageID: message.ID, startedWith: call.StartedWith, startedAt: call.StartedAt,
		}, nil)
		created = true
		return nil
	})
	return result, created, err
}

// callEntry writes the entry of a new call in the history, in the name of who starts it, and tells whom it concerns as
// a message does. The caller holds the conversation.
func (s *Service) callEntry(ctx context.Context, scope *tenant.Scope, conversationID, callID uuid.UUID) (dbgen.Message, error) {
	spaceID := scope.Space.ID
	seq, err := scope.Queries.NextMessageSeq(ctx, dbgen.NextMessageSeqParams{SpaceID: spaceID, ID: conversationID})
	if err != nil {
		return dbgen.Message{}, fmt.Errorf("assign sequence number: %w", err)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return dbgen.Message{}, err
	}
	message, err := scope.Queries.CreateMessage(ctx, dbgen.CreateMessageParams{
		SpaceID: spaceID, ID: id, ConversationID: conversationID, Seq: seq, AuthorID: scope.Member.ID,
		// No client sends it: the call stands for the client's id, which no other message of the author has.
		ClientID: callID, Body: "", Kind: string(openapi.CallEntry),
	})
	if err != nil {
		return dbgen.Message{}, fmt.Errorf("store entry of call: %w", err)
	}
	if err := s.index(ctx, scope, message); err != nil {
		return dbgen.Message{}, err
	}
	// A direct message rings: its other people get a notification, as for a message (docs/specification.md 3.14).
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, NotifyArgs{SpaceID: spaceID, MessageID: message.ID}, nil); err != nil {
		return dbgen.Message{}, fmt.Errorf("queue notifications: %w", err)
	}
	// Whoever starts a call has read what came before, as after sending.
	err = scope.Queries.SetLastReadSeq(ctx, dbgen.SetLastReadSeqParams{
		SpaceID: spaceID, ConversationID: conversationID, MemberID: scope.Member.ID, LastReadSeq: seq,
	})
	if err != nil {
		return dbgen.Message{}, fmt.Errorf("set read state: %w", err)
	}
	return message, nil
}

// JoinCall hands out what the acting member joins a call with at the media server: its address, and a token for the
// room of this call alone. sessionID is the session they ask with: they are in the call until it ends
// (LeaveCallsOfSessions).
func (s *Service) JoinCall(ctx context.Context, who tenant.Principal, sessionID, spaceID, conversationID, callID uuid.UUID) (openapi.CallToken, error) {
	if s.media == nil {
		return openapi.CallToken{}, apierror.CallsOff()
	}
	var result openapi.CallToken
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		// The call before the session, as everywhere: whoever ends a session asks for its calls after that.
		call, err := scope.Queries.HoldCall(ctx, dbgen.HoldCallParams{SpaceID: spaceID, ID: callID})
		if isNoRows(err) || (err == nil && call.ConversationID != conversationID) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load call: %w", err)
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if call.EndedAt != nil {
			return apierror.CallEnded()
		}
		me, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: spaceID, Ids: []uuid.UUID{scope.Member.ID}})
		if err != nil {
			return fmt.Errorf("load name of member: %w", err)
		}
		if len(me) != 1 {
			return apierror.NotFound()
		}
		participants, err := scope.Queries.ListCallParticipants(ctx, dbgen.ListCallParticipantsParams{SpaceID: spaceID, CallID: callID})
		if err != nil {
			return fmt.Errorf("load participants of call: %w", err)
		}
		present, inside := 0, false
		for _, p := range participants {
			if p.Present {
				present++
				inside = inside || p.MemberID == scope.Member.ID
			}
		}
		// Whoever is in it already joins again, from another device or after a lost connection, in their own place.
		if present >= s.maxCallPeople && !inside {
			return apierror.CallFull()
		}
		join, err := scope.Queries.NoteCallJoin(ctx, dbgen.NoteCallJoinParams{
			SpaceID: spaceID, CallID: callID, SessionID: sessionID, MemberID: scope.Member.ID,
		})
		if isNoRows(err) {
			// The session ended while the request was under way.
			return apierror.Unauthenticated()
		}
		if err != nil {
			return fmt.Errorf("note session of joining: %w", err)
		}
		token, expires, err := s.media.Token(media.Grant{
			Room: roomOf(spaceID, conversationID, callID), Identity: scope.Member.ID.String(), Name: me[0].Name,
			// Everybody in the call can read it: a random ID that leads to the session only here.
			Metadata: join.String(),
		})
		if err != nil {
			return err
		}
		result = openapi.CallToken{Url: s.media.URL(), Token: token, ExpiresAt: expires}
		return nil
	})
	return result, err
}

// CallEvent takes what the media server reports: somebody joined or left a room, or a room finished. A report about
// a room this installation knows nothing of, or that comes too late, changes nothing.
func (s *Service) CallEvent(ctx context.Context, event media.Event) error {
	switch event.Kind {
	case media.ParticipantJoined, media.ParticipantLeft, media.RoomFinished:
	default:
		// A track published or the like says nothing of who is in the call.
		return nil
	}
	spaceID, conversationID, callID, ok := parseRoom(event.Room)
	if !ok {
		// A media server shared with other applications reports their rooms as well.
		slog.DebugContext(ctx, "the media server reports a room of no call", "kind", event.Kind)
		return nil
	}
	err := s.tenants.InSpaceAsSystem(ctx, spaceID, func(scope *tenant.Scope) error {
		call, err := scope.Queries.LockCall(ctx, dbgen.LockCallParams{SpaceID: spaceID, ID: callID})
		if isNoRows(err) || (err == nil && call.ConversationID != conversationID) {
			if event.Kind != media.ParticipantJoined {
				return nil
			}
			// The room of a call that is gone, such as one of a deleted channel, takes nobody in: whoever joins with a
			// token from before closes it again.
			return s.closeRoom(ctx, scope.Tx, event.Room)
		}
		if err != nil {
			return fmt.Errorf("lock call: %w", err)
		}
		switch event.Kind {
		case media.ParticipantJoined:
			return s.joined(ctx, scope, call, event)
		case media.ParticipantLeft:
			memberID, ok := memberOf(event.Participant)
			if !ok {
				return nil
			}
			left, err := scope.Queries.LeaveCall(ctx, dbgen.LeaveCallParams{
				SpaceID: spaceID, CallID: callID, MemberID: memberID, Session: event.Participant.Session, At: event.At,
			})
			if err != nil {
				return fmt.Errorf("note departure from call: %w", err)
			}
			if left > 0 {
				callChanged(scope, conversationID, callID)
			}
			return nil
		case media.RoomFinished:
			return s.endCall(ctx, scope, call, event.At)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}

// joined notes somebody who joined a call, or takes them out again if they may not be there: the token they joined
// with may be older than the end of the call, than their departure from the conversation, or than the end of their
// session. The caller holds the call.
func (s *Service) joined(ctx context.Context, scope *tenant.Scope, call dbgen.Call, event media.Event) error {
	memberID, ok := memberOf(event.Participant)
	if !ok {
		// Nobody api let in, but a token of another key of a media server shared with other applications: the
		// comparison takes them out (reconcile).
		return nil
	}
	allowed := false
	if call.EndedAt == nil {
		var err error
		if allowed, err = mayBeInCall(ctx, scope.Queries, call, memberID); err != nil {
			return err
		}
	}
	if !allowed {
		return s.takeOut(ctx, scope, call, memberID, nil)
	}
	ended, err := endedJoins(ctx, scope.Queries, call, []media.Participant{event.Participant})
	if err != nil {
		return err
	}
	if len(ended) > 0 {
		return s.takeOut(ctx, scope, call, memberID, &ended[0])
	}
	err = scope.Queries.JoinCall(ctx, dbgen.JoinCallParams{
		SpaceID: call.SpaceID, CallID: call.ID, MemberID: memberID, Session: event.Participant.Session, At: event.At,
	})
	if err != nil {
		return fmt.Errorf("note joining of call: %w", err)
	}
	callChanged(scope, call.ConversationID, call.ID)
	return nil
}

// memberOf is the member a participant of a room is; a token of api names nobody else, and always in the spelling of
// uuid.UUID.String. Another spelling of the same ID, which uuid.Parse accepts as well, is somebody else: the media
// server knows them by it, and only by it takes them out.
func memberOf(p media.Participant) (uuid.UUID, bool) {
	id, err := uuid.Parse(p.Identity)
	return id, err == nil && id.String() == p.Identity
}

// joinOf is the join a participant's token names (JoinCall): with which session they are in the call. A token of a pod
// of the previous release names none.
func joinOf(p media.Participant) (uuid.UUID, bool) {
	id, err := uuid.Parse(p.Metadata)
	return id, err == nil && id != uuid.Nil
}

// endedJoins returns the joins of the participants whose session has ended. Whoever names none is not among them: they
// stay (docs/specification.md 3.29).
func endedJoins(ctx context.Context, queries *dbgen.Queries, call dbgen.Call, participants []media.Participant) ([]uuid.UUID, error) {
	var joins []uuid.UUID
	for _, p := range participants {
		if join, ok := joinOf(p); ok {
			joins = append(joins, join)
		}
	}
	if len(joins) == 0 {
		return nil, nil
	}
	live, err := queries.ListLiveCallJoins(ctx, dbgen.ListLiveCallJoinsParams{SpaceID: call.SpaceID, CallID: call.ID, Ids: joins})
	if err != nil {
		return nil, fmt.Errorf("check sessions of call: %w", err)
	}
	return slices.DeleteFunc(joins, func(join uuid.UUID) bool { return slices.Contains(live, join) }), nil
}

// mayBeInCall reports whether the member may be in the call: an active person who belongs to its conversation, which
// is neither archived nor deleted.
func mayBeInCall(ctx context.Context, queries *dbgen.Queries, call dbgen.Call, memberID uuid.UUID) (bool, error) {
	allowed, err := allowedInCall(ctx, queries, call, []uuid.UUID{memberID})
	return len(allowed) == 1, err
}

// allowedInCall returns who of ids may be in the call (mayBeInCall).
func allowedInCall(ctx context.Context, queries *dbgen.Queries, call dbgen.Call, ids []uuid.UUID) ([]uuid.UUID, error) {
	conversation, err := queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: call.SpaceID, ID: call.ConversationID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load conversation of call: %w", err)
	}
	if conversation.DeletedAt != nil || conversation.ArchivedAt != nil || len(ids) == 0 {
		return nil, nil
	}
	allowed, err := queries.ListActiveConversationMembersAmong(ctx, dbgen.ListActiveConversationMembersAmongParams{
		SpaceID: call.SpaceID, ConversationID: call.ConversationID, Ids: ids,
	})
	if err != nil {
		return nil, fmt.Errorf("check who may be in call: %w", err)
	}
	return allowed, nil
}

// takeOut queues the removal of a member from the room of a call, after the transaction; with join only while they are
// in it with that join.
func (s *Service) takeOut(ctx context.Context, scope *tenant.Scope, call dbgen.Call, memberID uuid.UUID, join *uuid.UUID) error {
	conversationID := call.ConversationID
	args := CallLeaveArgs{SpaceID: call.SpaceID, MemberID: memberID, ConversationID: &conversationID, CallID: &call.ID, JoinID: join}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, args, nil); err != nil {
		return fmt.Errorf("queue removal from call: %w", err)
	}
	return nil
}

// endCall ends a running call: at the last departure the media server reported, or at at. The entry in the history
// says so now. The caller holds the call.
func (s *Service) endCall(ctx context.Context, scope *tenant.Scope, call dbgen.Call, at time.Time) error {
	ended, err := scope.Queries.EndCall(ctx, dbgen.EndCallParams{SpaceID: call.SpaceID, ID: call.ID, At: at})
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("end call: %w", err)
	}
	if err := scope.Queries.LeaveEndedCall(ctx, dbgen.LeaveEndedCallParams{SpaceID: call.SpaceID, CallID: call.ID, EndedAt: *ended.EndedAt}); err != nil {
		return fmt.Errorf("note departures at end of call: %w", err)
	}
	if err := scope.Queries.ForgetCallJoins(ctx, dbgen.ForgetCallJoinsParams{SpaceID: call.SpaceID, CallID: call.ID}); err != nil {
		return fmt.Errorf("forget sessions of ended call: %w", err)
	}
	message, err := scope.Queries.TouchMessage(ctx, dbgen.TouchMessageParams{SpaceID: call.SpaceID, ID: call.MessageID})
	if err != nil {
		return fmt.Errorf("count change of entry of call: %w", err)
	}
	shown, err := s.show(ctx, scope, message)
	if err != nil {
		return err
	}
	if err := s.emitMessage(ctx, scope, openapi.MessageUpdated, shown, messageChange{}); err != nil {
		return err
	}
	callChanged(scope, call.ConversationID, call.ID)
	return nil
}

// leaveCalls takes a member out of the calls they may no longer be in: those of the conversation they left, or with
// conversationID nil every call of the Space. The job runs after the transaction and checks anew.
func (s *Service) leaveCalls(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID uuid.UUID, conversationID *uuid.UUID, memberID uuid.UUID) error {
	running, err := queries.ListRunningCalls(ctx, dbgen.ListRunningCallsParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("look up running calls: %w", err)
	}
	if len(running) == 0 {
		return nil
	}
	args := CallLeaveArgs{SpaceID: spaceID, MemberID: memberID, ConversationID: conversationID}
	if _, err := s.jobs.InsertTx(ctx, tx, args, nil); err != nil {
		return fmt.Errorf("queue removal from calls: %w", err)
	}
	return nil
}

// closeCalls ends the running call of a channel that is deleted and closes its room after the transaction: the purge
// takes the call along within seconds, and with it what the comparison would need to take anybody out. Nobody hears of
// the end; the channel is gone for everybody. The caller holds the conversation.
func (s *Service) closeCalls(ctx context.Context, tx pgx.Tx, queries *dbgen.Queries, spaceID, conversationID uuid.UUID) error {
	running, err := queries.ListRunningCalls(ctx, dbgen.ListRunningCallsParams{SpaceID: spaceID, ConversationID: &conversationID})
	if err != nil {
		return fmt.Errorf("look up running calls: %w", err)
	}
	for _, call := range running {
		ended, err := queries.EndCall(ctx, dbgen.EndCallParams{SpaceID: spaceID, ID: call.ID, At: s.now()})
		if isNoRows(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("end call: %w", err)
		}
		if err := queries.LeaveEndedCall(ctx, dbgen.LeaveEndedCallParams{SpaceID: spaceID, CallID: call.ID, EndedAt: *ended.EndedAt}); err != nil {
			return fmt.Errorf("note departures at end of call: %w", err)
		}
		if err := queries.ForgetCallJoins(ctx, dbgen.ForgetCallJoinsParams{SpaceID: spaceID, CallID: call.ID}); err != nil {
			return fmt.Errorf("forget sessions of ended call: %w", err)
		}
		if err := s.closeRoom(ctx, tx, roomOf(spaceID, conversationID, call.ID)); err != nil {
			return err
		}
	}
	return nil
}

// closeRoom queues the closing of a room at the media server, after the transaction.
func (s *Service) closeRoom(ctx context.Context, tx pgx.Tx, room string) error {
	if _, err := s.jobs.InsertTx(ctx, tx, CallCloseArgs{Room: room}, nil); err != nil {
		return fmt.Errorf("queue closing of room of call: %w", err)
	}
	return nil
}

// LeaveCalls takes a member who is locked out of the Space, or becomes a guest, out of the calls they may no longer
// be in. The calls of a conversation they are still in, they stay in.
func (s *Service) LeaveCalls(ctx context.Context, change Change, memberID uuid.UUID) error {
	return s.leaveCalls(ctx, change.Tx, change.Queries, change.SpaceID, nil, memberID)
}

// Inserter queues a job in the transaction of the change it follows from.
type Inserter interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
}

// LeaveCallsOfSessions takes whoever joined a running call with one of these sessions out of it, after the transaction,
// which has deleted the sessions (docs/specification.md 3.29). Whatever ends a session calls it, in the transaction of
// the deletion and after it: a join under way holds its session, so the deletion has waited for it and this sees it.
// Whoever is in the call with another session by the time the job runs stays.
func LeaveCallsOfSessions(ctx context.Context, tx pgx.Tx, jobs Inserter, ended []uuid.UUID) error {
	if len(ended) == 0 {
		return nil
	}
	joins, err := dbgen.New(tx).EndCallJoins(ctx, ended)
	if err != nil {
		return fmt.Errorf("look up calls of ended sessions: %w", err)
	}
	for _, join := range joins {
		args := CallLeaveArgs{
			SpaceID: join.SpaceID, MemberID: join.MemberID, ConversationID: &join.ConversationID, CallID: &join.CallID, JoinID: &join.JoinID,
		}
		if _, err := jobs.InsertTx(ctx, tx, args, nil); err != nil {
			return fmt.Errorf("queue removal from call of ended session: %w", err)
		}
	}
	return nil
}

// CallCheckArgs compares a running call with its room at the media server, every minute until the call has ended:
// it notes whoever joined or left without a report, takes out whoever may no longer be there, and ends a call whose
// room has had nobody in it for callEmptyGrace, since its start or the last change.
type CallCheckArgs struct {
	SpaceID uuid.UUID `json:"spaceId"`
	CallID  uuid.UUID `json:"callId"`
}

func (CallCheckArgs) Kind() string { return "call_check" }

func (CallCheckArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueCalls, MaxAttempts: callAttempts, UniqueOpts: river.UniqueOpts{ByArgs: true}}
}

type CallCheckWorker struct {
	river.WorkerDefaults[CallCheckArgs]
	service *Service
}

func NewCallCheckWorker(service *Service) *CallCheckWorker {
	return &CallCheckWorker{service: service}
}

func (w *CallCheckWorker) Timeout(*river.Job[CallCheckArgs]) time.Duration {
	return callJobTimeout
}

func (w *CallCheckWorker) Work(ctx context.Context, job *river.Job[CallCheckArgs]) error {
	done, err := w.service.checkCall(ctx, job.Args)
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		// The next look comes all the same: a media server that does not answer now may answer in a minute. A snooze
		// counts no attempt.
		level := slog.LevelWarn
		if errors.Is(err, errMedia) {
			level = slog.LevelDebug
		}
		slog.Log(ctx, level, "call could not be checked", "spaceId", job.Args.SpaceID, "callId", job.Args.CallID, "error", err)
		return river.JobSnooze(callCheckInterval)
	}
	if done {
		return nil
	}
	return river.JobSnooze(callCheckInterval)
}

// checkCall compares a call with its room once and reports whether the call has ended.
func (s *Service) checkCall(ctx context.Context, args CallCheckArgs) (bool, error) {
	var call dbgen.Call
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		var err error
		call, err = scope.Queries.GetCall(ctx, dbgen.GetCallParams{SpaceID: args.SpaceID, ID: args.CallID})
		return err
	})
	if isNoRows(err) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	if call.EndedAt != nil {
		return true, nil
	}
	if s.media == nil {
		// The installation switched calls off: whatever still runs ends.
		return true, s.endNow(ctx, args)
	}
	room := roomOf(call.SpaceID, call.ConversationID, call.ID)
	// An empty room is no sign of its end by itself: it exists only from the first join on, and after a restart of the
	// media server it is empty until people join again.
	participants, err := s.media.Participants(ctx, room)
	if err != nil {
		return false, fmt.Errorf("%w: %w", errMedia, err)
	}
	var out []removal
	ended := false
	err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		out, ended = nil, false
		locked, err := scope.Queries.LockCall(ctx, dbgen.LockCallParams{SpaceID: args.SpaceID, ID: args.CallID})
		if err != nil {
			return fmt.Errorf("lock call: %w", err)
		}
		if locked.EndedAt != nil {
			ended = true
			return nil
		}
		var present int
		var quiet time.Time
		out, present, quiet, err = s.reconcile(ctx, scope, locked, participants)
		// Whoever is taken out leaves first: a call that ended would no longer try again should that fail.
		if err != nil || present > 0 || len(out) > 0 || s.now().Sub(quiet) < callEmptyGrace {
			return err
		}
		ended = true
		return s.endCall(ctx, scope, locked, s.now())
	})
	if err != nil {
		return false, err
	}
	for _, who := range out {
		if err := s.remove(ctx, room, who); err != nil {
			return false, fmt.Errorf("%w: %w", errMedia, err)
		}
	}
	return ended, nil
}

// removal is somebody to take out of a room: whoever is there as identity, or, if their session ended, only while they
// are there with join.
type removal struct {
	identity string
	join     *uuid.UUID
}

// remove takes somebody out of a room. The media server knows a person by the same identity whatever session they
// joined with, and lets the last one in take the place of the one before: it is asked right before who is there, so
// that somebody who has joined with another session meanwhile stays.
func (s *Service) remove(ctx context.Context, room string, who removal) error {
	if who.join != nil {
		participants, err := s.media.Participants(ctx, room)
		if err != nil {
			return err
		}
		there := slices.ContainsFunc(participants, func(p media.Participant) bool {
			join, ok := joinOf(p)
			return ok && join == *who.join && p.Identity == who.identity
		})
		if !there {
			return nil
		}
	}
	return s.media.Remove(ctx, room, who.identity)
}

// reconcile makes what the database says of who is in a call what the room says, and returns whom to take out, how many
// who may be there are, and since when nothing changed: the start or the last join or departure. The caller holds the
// call.
func (s *Service) reconcile(ctx context.Context, scope *tenant.Scope, call dbgen.Call, participants []media.Participant) ([]removal, int, time.Time, error) {
	inRoom := map[uuid.UUID]media.Participant{}
	var ids []uuid.UUID
	var out []removal
	for _, p := range participants {
		id, ok := memberOf(p)
		if !ok {
			// Nobody api let in: a token of another key of a media server shared with other applications.
			out = append(out, removal{identity: p.Identity})
			continue
		}
		inRoom[id] = p
		ids = append(ids, id)
	}
	allowed, err := allowedInCall(ctx, scope.Queries, call, ids)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	over, err := endedJoins(ctx, scope.Queries, call, participants)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	rows, err := scope.Queries.ListCallParticipants(ctx, dbgen.ListCallParticipantsParams{SpaceID: call.SpaceID, CallID: call.ID})
	if err != nil {
		return nil, 0, time.Time{}, fmt.Errorf("load participants of call: %w", err)
	}
	noted := make(map[uuid.UUID]dbgen.CallParticipant, len(rows))
	quiet := call.StartedAt
	for _, row := range rows {
		noted[row.MemberID] = row
		if row.ChangedAt.After(quiet) {
			quiet = row.ChangedAt
		}
	}
	now := s.now()
	changed := false
	present := 0
	for _, id := range ids {
		who := removal{identity: id.String()}
		if join, ok := joinOf(inRoom[id]); ok && slices.Contains(over, join) && slices.Contains(allowed, id) {
			who.join = &join
		}
		if who.join != nil || !slices.Contains(allowed, id) {
			// Out of the call already, also while the media server has yet to take them out of its room.
			out = append(out, who)
			if row, ok := noted[id]; ok && row.Present {
				session := row.Session
				if who.join != nil {
					// Only the one the ended session joined with: they may have joined with another since the room was asked.
					session = inRoom[id].Session
				}
				left, err := scope.Queries.LeaveCall(ctx, dbgen.LeaveCallParams{
					SpaceID: call.SpaceID, CallID: call.ID, MemberID: id, Session: session, At: now,
				})
				if err != nil {
					return nil, 0, time.Time{}, fmt.Errorf("note departure from call: %w", err)
				}
				changed = changed || left > 0
			}
			continue
		}
		present++
		row, ok := noted[id]
		if ok && row.Present && row.Session == inRoom[id].Session {
			continue
		}
		err := scope.Queries.JoinCall(ctx, dbgen.JoinCallParams{SpaceID: call.SpaceID, CallID: call.ID, MemberID: id, Session: inRoom[id].Session, At: now})
		if err != nil {
			return nil, 0, time.Time{}, fmt.Errorf("note joining of call: %w", err)
		}
		changed = true
	}
	for _, row := range rows {
		if _, there := inRoom[row.MemberID]; there || !row.Present {
			continue
		}
		left, err := scope.Queries.LeaveCall(ctx, dbgen.LeaveCallParams{
			SpaceID: call.SpaceID, CallID: call.ID, MemberID: row.MemberID, Session: row.Session, At: now,
		})
		if err != nil {
			return nil, 0, time.Time{}, fmt.Errorf("note departure from call: %w", err)
		}
		changed = changed || left > 0
	}
	if changed {
		callChanged(scope, call.ConversationID, call.ID)
		quiet = now
	}
	return out, present, quiet, nil
}

// endNow ends a call at once.
func (s *Service) endNow(ctx context.Context, args CallCheckArgs) error {
	return s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		call, err := scope.Queries.LockCall(ctx, dbgen.LockCallParams{SpaceID: args.SpaceID, ID: args.CallID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock call: %w", err)
		}
		return s.endCall(ctx, scope, call, s.now())
	})
}

// CallLeaveArgs takes a member out of the rooms of the calls they may no longer be in: of one call, of the calls of
// one conversation, or of every call of the Space. Whoever may be there again by the time the job runs stays.
type CallLeaveArgs struct {
	SpaceID        uuid.UUID  `json:"spaceId"`
	MemberID       uuid.UUID  `json:"memberId"`
	ConversationID *uuid.UUID `json:"conversationId,omitempty"`
	CallID         *uuid.UUID `json:"callId,omitempty"`
	// JoinID is with which join the member is in the call CallID of ConversationID when the session of that join has
	// ended: they go only while they are there with it. A worker of the previous release does not know it and finds that
	// the member may be there; the next comparison of a newer one takes them out (CallCheckArgs).
	JoinID *uuid.UUID `json:"joinId,omitempty"`
}

func (CallLeaveArgs) Kind() string { return "call_leave" }

func (CallLeaveArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueCalls, MaxAttempts: callAttempts}
}

type CallLeaveWorker struct {
	river.WorkerDefaults[CallLeaveArgs]
	service *Service
}

func NewCallLeaveWorker(service *Service) *CallLeaveWorker {
	return &CallLeaveWorker{service: service}
}

func (w *CallLeaveWorker) Timeout(*river.Job[CallLeaveArgs]) time.Duration {
	return callJobTimeout
}

func (w *CallLeaveWorker) Work(ctx context.Context, job *river.Job[CallLeaveArgs]) error {
	s, args := w.service, job.Args
	if s.media == nil {
		return nil
	}
	if args.JoinID != nil && args.ConversationID != nil && args.CallID != nil {
		room := roomOf(args.SpaceID, *args.ConversationID, *args.CallID)
		return s.remove(ctx, room, removal{identity: args.MemberID.String(), join: args.JoinID})
	}
	var rooms []string
	var closing string
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		rooms, closing = nil, ""
		running, err := scope.Queries.ListRunningCalls(ctx, dbgen.ListRunningCallsParams{SpaceID: args.SpaceID, ConversationID: args.ConversationID})
		if err != nil {
			return fmt.Errorf("look up running calls: %w", err)
		}
		for _, call := range running {
			if args.CallID != nil && call.ID != *args.CallID {
				continue
			}
			allowed, err := mayBeInCall(ctx, scope.Queries, call, args.MemberID)
			if err != nil {
				return err
			}
			if !allowed {
				rooms = append(rooms, roomOf(call.SpaceID, call.ConversationID, call.ID))
			}
		}
		// The call may have ended in the meantime: its room, if it still exists, takes nobody in any more.
		if args.CallID != nil && !slices.ContainsFunc(running, func(c dbgen.Call) bool { return c.ID == *args.CallID }) {
			call, err := scope.Queries.GetCall(ctx, dbgen.GetCallParams{SpaceID: args.SpaceID, ID: *args.CallID})
			switch {
			case err == nil:
				rooms = append(rooms, roomOf(call.SpaceID, call.ConversationID, call.ID))
			case isNoRows(err) && args.ConversationID != nil:
				// The call is gone since, with its channel: its room takes nobody in.
				closing = roomOf(args.SpaceID, *args.ConversationID, *args.CallID)
			case !isNoRows(err):
				return fmt.Errorf("load call: %w", err)
			}
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, room := range rooms {
		if err := s.media.Remove(ctx, room, args.MemberID.String()); err != nil {
			return err
		}
	}
	if closing != "" {
		return s.media.Close(ctx, closing)
	}
	return nil
}

// CallCloseArgs closes a room at the media server: the room of a call whose channel was deleted, or one somebody joined
// after its call was gone. Whoever is in it is out at once.
type CallCloseArgs struct {
	Room string `json:"room"`
}

func (CallCloseArgs) Kind() string { return "call_close" }

func (CallCloseArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueCalls, MaxAttempts: callAttempts}
}

type CallCloseWorker struct {
	river.WorkerDefaults[CallCloseArgs]
	service *Service
}

func NewCallCloseWorker(service *Service) *CallCloseWorker {
	return &CallCloseWorker{service: service}
}

func (w *CallCloseWorker) Timeout(*river.Job[CallCloseArgs]) time.Duration {
	return callJobTimeout
}

func (w *CallCloseWorker) Work(ctx context.Context, job *river.Job[CallCloseArgs]) error {
	if w.service.media == nil {
		return nil
	}
	return w.service.media.Close(ctx, job.Args.Room)
}
