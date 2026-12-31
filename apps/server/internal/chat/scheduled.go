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
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Limits of scheduled messages. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in
// step.
const (
	// MaxScheduledMessagesPerMember counts pending and failed ones together, per member and space.
	MaxScheduledMessagesPerMember = 100
	ScheduleMinSeconds            = 60
	ScheduleMaxDays               = 120
)

const (
	scheduleMinAhead = ScheduleMinSeconds * time.Second
	scheduleMaxAhead = ScheduleMaxDays * 24 * time.Hour

	scheduledPending = "pending"

	// scheduledSendTimeout is how long sending one message may take, as long as a request would.
	scheduledSendTimeout = time.Minute
	// scheduledSendAttempts is how often the job tries when the database fails it. With the backoff of the queue
	// that is a few minutes; then the message fails with `error`. What sending refuses is never tried again.
	scheduledSendAttempts = 5
	// scheduledFailTimeout is how long marking a message as failed may take after the last attempt, whose own time
	// may be up; scheduledFailRetry is when the job tries again if the database does not answer even then.
	scheduledFailTimeout = 30 * time.Second
	scheduledFailRetry   = time.Minute
)

// ScheduledSendArgs sends a scheduled message at its time, as if its author sent it then (docs/specification.md
// 3.19). The job is inserted in the transaction that schedules the message or gives it a new time; the row names
// the job that is due, and any other does nothing.
type ScheduledSendArgs struct {
	SpaceID            uuid.UUID `json:"spaceId"`
	ScheduledMessageID uuid.UUID `json:"scheduledMessageId"`
	// AccountID is whose the message is: the job sends in a transaction of that account, with every check of
	// sending.
	AccountID uuid.UUID `json:"accountId"`
}

func (ScheduledSendArgs) Kind() string { return "scheduled_message_send" }

// scheduledCursor is the position in the list of one's scheduled messages: the last entry of a page.
type scheduledCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// scheduledChanged tells the member that their scheduled messages in the space are different now; the event
// carries nothing, the browser loads the list (docs/specification.md 5.8).
func scheduledChanged(outbox *tenant.Outbox, spaceID, memberID uuid.UUID) {
	outbox.Emit(events.ToMember(spaceID, memberID), openapi.ScheduledChangedEvent{
		Type: openapi.ScheduledChanged, SpaceId: spaceID,
	})
}

// presentScheduled turns stored scheduled messages into what the API hands out: with the names of whom they
// mention and their files. A guest gets the names only of whom they see, as in a message (present).
func (s *Service) presentScheduled(ctx context.Context, scope *tenant.Scope, rows []dbgen.ScheduledMessage) ([]openapi.ScheduledMessage, error) {
	views := make([]openapi.ScheduledMessage, 0, len(rows))
	if len(rows) == 0 {
		return views, nil
	}
	named := make([]mentioned, len(rows))
	var memberIDs, ids []uuid.UUID
	for i, row := range rows {
		ids = append(ids, row.ID)
		named[i] = mentionsIn(row.Body)
		for _, id := range named[i].members {
			if !slices.Contains(memberIDs, id) {
				memberIDs = append(memberIDs, id)
			}
		}
	}
	members := map[uuid.UUID]openapi.MemberRef{}
	if len(memberIDs) > 0 {
		refs, err := scope.Queries.ListMemberRefs(ctx, dbgen.ListMemberRefsParams{SpaceID: scope.Space.ID, Ids: memberIDs})
		if err != nil {
			return nil, fmt.Errorf("load mentioned members: %w", err)
		}
		seen, err := seenMembers(ctx, scope, memberIDs)
		if err != nil {
			return nil, err
		}
		for _, ref := range refs {
			if seen[ref.ID] {
				members[ref.ID] = memberRef(scope.Space.ID, ref.ID, ref.Kind, ref.Name, ref.Status, ref.Role, ref.AvatarID, ref.ExternalSpace)
			}
		}
	}
	files, err := scope.Queries.ListFilesOfScheduledMessages(ctx, dbgen.ListFilesOfScheduledMessagesParams{
		SpaceID: scope.Space.ID, ScheduledMessageIds: ids,
	})
	if err != nil {
		return nil, fmt.Errorf("load files of scheduled messages: %w", err)
	}
	attachments := map[uuid.UUID][]openapi.File{}
	for _, file := range files {
		attachments[*file.ScheduledMessageID] = append(attachments[*file.ScheduledMessageID], fileView(scope.Space.ID, file))
	}
	for i, row := range rows {
		view := openapi.ScheduledMessage{
			Id:                 row.ID,
			ConversationId:     row.ConversationID,
			ThreadRootId:       row.ThreadRootID,
			ClientId:           row.ClientID,
			Body:               row.Body,
			Mentions:           []openapi.MemberRef{},
			MentionsAll:        named[i].everyone,
			Attachments:        []openapi.File{},
			SendAt:             row.SendAt,
			AlsoInConversation: &row.AlsoInConversation,
			Priority:           (*openapi.MessagePriority)(row.Priority),
			State:              openapi.ScheduledMessageState(row.State),
			Etag:               etag.Of(row.Version),
			CreatedAt:          row.CreatedAt,
			Via:                row.Via,

			AcknowledgementRequested: &row.AcknowledgementRequested,
		}
		if row.Failure != nil {
			failure := openapi.ScheduledMessageFailure(*row.Failure)
			view.Failure = &failure
		}
		for _, id := range named[i].members {
			// An id nobody in the space answers to stays text, as in a message.
			if member, ok := members[id]; ok {
				view.Mentions = append(view.Mentions, member)
			}
		}
		if own := attachments[row.ID]; own != nil {
			view.Attachments = own
		}
		views = append(views, view)
	}
	return views, nil
}

func (s *Service) showScheduled(ctx context.Context, scope *tenant.Scope, row dbgen.ScheduledMessage) (openapi.ScheduledMessage, error) {
	views, err := s.presentScheduled(ctx, scope, []dbgen.ScheduledMessage{row})
	if err != nil {
		return openapi.ScheduledMessage{}, err
	}
	return views[0], nil
}

// sendAtFrom checks the time of a scheduled message: at least scheduleMinAhead and at most scheduleMaxAhead from
// now. With soonIsNow, a time closer than the minimum, the past included, means now: that is "send now".
// PostgreSQL keeps microseconds, and so does the answer.
func (s *Service) sendAtFrom(at time.Time, soonIsNow bool) (time.Time, error) {
	now := s.now()
	switch {
	case at.After(now.Add(scheduleMaxAhead)):
		return time.Time{}, invalidField("sendAt", apierror.FieldInvalid)
	case at.Before(now.Add(scheduleMinAhead)) && soonIsNow:
		return now.UTC().Truncate(time.Microsecond), nil
	case at.Before(now.Add(scheduleMinAhead)):
		return time.Time{}, invalidField("sendAt", apierror.FieldInvalid)
	}
	return at.UTC().Truncate(time.Microsecond), nil
}

// queueSend inserts the job that sends a scheduled message at its time and returns its number for the row.
func (s *Service) queueSend(ctx context.Context, scope *tenant.Scope, id uuid.UUID, at time.Time) (int64, error) {
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, ScheduledSendArgs{
		SpaceID: scope.Space.ID, ScheduledMessageID: id, AccountID: scope.Member.AccountID,
	}, &river.InsertOpts{ScheduledAt: at, MaxAttempts: scheduledSendAttempts})
	if err != nil {
		return 0, fmt.Errorf("queue sending of scheduled message: %w", err)
	}
	return queued.Job.ID, nil
}

// dropJob deletes the job a scheduled or a saved message no longer needs. One that is running right now stays: it waits
// for the row and then finds that it is no longer the one due (dueFor, remindedBy).
func (s *Service) dropJob(ctx context.Context, scope *tenant.Scope, jobID *int64) error {
	if jobID == nil {
		return nil
	}
	_, err := s.jobs.JobDeleteTx(ctx, scope.Tx, *jobID)
	if err == nil || errors.Is(err, rivertype.ErrNotFound) || errors.Is(err, rivertype.ErrJobRunning) {
		return nil
	}
	return fmt.Errorf("drop job that is no longer needed: %w", err)
}

// replyRoot checks the message a reply would answer, as sending does (noteReply), without locking it: only
// sending changes the message.
func replyRoot(ctx context.Context, scope *tenant.Scope, conversationID, rootID uuid.UUID) error {
	root, err := scope.Queries.GetMessage(ctx, dbgen.GetMessageParams{SpaceID: scope.Space.ID, ConversationID: conversationID, ID: rootID})
	if isNoRows(err) {
		return apierror.NotFound()
	}
	if err != nil {
		return fmt.Errorf("load message replied to: %w", err)
	}
	if root.ThreadRootID != nil || (root.DeletedAt != nil && root.ReplyCount == 0) {
		return apierror.NotFound()
	}
	return notSelfDeleting(ctx, scope, root)
}

// ErrAlreadySent means that an application schedules a message whose clientId belongs to one that is sent: it learns
// that there is nothing left to do (docs/specification.md 3.30).
var ErrAlreadySent = errors.New("chat: the message with this client id is sent already")

// CreateScheduledMessage stores a message that the server sends at its time (docs/specification.md 3.19). It
// checks what sending checks; clientId names it, and the same one arriving again returns the stored one with
// created false.
func (s *Service) CreateScheduledMessage(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID, body openapi.ScheduledMessageCreate) (openapi.ScheduledMessage, bool, error) {
	attachments := attachmentsIn(body.Attachments)
	ready, err := preparePost(Post{
		ClientID: body.ClientId, Body: body.Body, ThreadRootID: body.ThreadRootId, Attachments: attachments,
		AlsoInConversation: body.AlsoInConversation != nil && *body.AlsoInConversation,
		Priority:           body.Priority, AcknowledgementRequested: body.AcknowledgementRequested != nil && *body.AcknowledgementRequested,
	})
	if err != nil {
		return openapi.ScheduledMessage{}, false, err
	}

	var result openapi.ScheduledMessage
	var created bool
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result, created = openapi.ScheduledMessage{}, false
		if marksForbidden(scope, ready.Post) {
			return apierror.Forbidden()
		}
		conversation, err := readable(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		// One after the other per member: the limit and the client id hold for both of two at once.
		if err := scope.Queries.LockScheduledQuota(ctx, scope.Member.ID.String()); err != nil {
			return fmt.Errorf("line up for scheduling: %w", err)
		}
		stored, err := scope.Queries.GetScheduledMessageByClientID(ctx, dbgen.GetScheduledMessageByClientIDParams{
			SpaceID: spaceID, ConversationID: conversationID, AuthorID: scope.Member.ID, ClientID: body.ClientId,
		})
		if err == nil {
			result, err = s.showScheduled(ctx, scope, stored)
			return err
		}
		if !isNoRows(err) {
			return fmt.Errorf("look up scheduled message of client: %w", err)
		}
		if scope.Via != nil {
			// Sent by now, or used for a message that was sent at once: at its time it would be dropped in silence.
			_, err := scope.Queries.GetMessageByClientID(ctx, dbgen.GetMessageByClientIDParams{
				SpaceID: spaceID, ConversationID: conversationID, AuthorID: scope.Member.ID, ClientID: body.ClientId,
			})
			if err == nil {
				return fmt.Errorf("%w: %w", ErrAlreadySent, invalidField("clientId", apierror.FieldInvalid))
			}
			if !isNoRows(err) {
				return fmt.Errorf("look up message of client: %w", err)
			}
		}
		// Only now: a call that is repeated may come when its time is near or past.
		sendAt, err := s.sendAtFrom(body.SendAt, false)
		if err != nil {
			return err
		}
		if _, err := mayMention(ctx, scope, conversation, ready.named, nil); err != nil {
			return err
		}
		if conversation.ArchivedAt != nil {
			return apierror.ConversationArchived()
		}
		if err := checkPosting(ctx, scope, conversation, ready.isReply()); err != nil {
			return err
		}
		if ready.ThreadRootID != nil {
			if err := replyRoot(ctx, scope, conversationID, *ready.ThreadRootID); err != nil {
				return err
			}
		}
		count, err := scope.Queries.CountScheduledMessagesOfMember(ctx, dbgen.CountScheduledMessagesOfMemberParams{SpaceID: spaceID, AuthorID: scope.Member.ID})
		if err != nil {
			return fmt.Errorf("count scheduled messages: %w", err)
		}
		if count >= MaxScheduledMessagesPerMember {
			return apierror.LimitReached("the member has as many scheduled messages as allowed")
		}
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		jobID, err := s.queueSend(ctx, scope, id, sendAt)
		if err != nil {
			return err
		}
		row, err := scope.Queries.CreateScheduledMessage(ctx, dbgen.CreateScheduledMessageParams{
			SpaceID:            spaceID,
			ID:                 id,
			ConversationID:     conversationID,
			ThreadRootID:       ready.ThreadRootID,
			AuthorID:           scope.Member.ID,
			ClientID:           body.ClientId,
			Body:               ready.text,
			SendAt:             sendAt,
			JobID:              &jobID,
			Via:                scope.Via,
			AlsoInConversation: ready.AlsoInConversation,
			Priority:           (*string)(ready.Priority),

			AcknowledgementRequested: ready.AcknowledgementRequested,
		})
		if ready.ThreadRootID != nil && refersToNothing(err) {
			// Retention has just removed the message it answers.
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("store scheduled message: %w", err)
		}
		if len(attachments) > 0 {
			claimed, err := scope.Queries.ClaimFilesForScheduledMessage(ctx, dbgen.ClaimFilesForScheduledMessageParams{
				SpaceID: spaceID, ScheduledMessageID: &row.ID, FileIds: attachments,
				ConversationID: &conversationID, UploaderID: scope.Member.ID,
			})
			if err != nil {
				return fmt.Errorf("claim files for scheduled message: %w", err)
			}
			if len(claimed) != len(attachments) {
				return invalidField("attachments", apierror.FieldInvalid)
			}
		}
		if err := draftSent(ctx, scope, draftPlace{conversationID: conversationID, threadRootID: ready.ThreadRootID}); err != nil {
			return err
		}
		if result, err = s.showScheduled(ctx, scope, row); err != nil {
			return err
		}
		created = true
		scheduledChanged(scope.Outbox, spaceID, scope.Member.ID)
		return nil
	})
	return result, created, err
}

// ListScheduledMessages returns a page of the member's own scheduled messages, the next one due first.
func (s *Service) ListScheduledMessages(ctx context.Context, accountID, spaceID uuid.UUID, cursor *string, limit *int) (openapi.ScheduledMessageList, error) {
	var list openapi.ScheduledMessageList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: earlier than any time, ahead of any id.
	position := scheduledCursor{At: time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Nil}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ScheduledMessageList{Items: []openapi.ScheduledMessage{}}
		rows, err := scope.Queries.ListScheduledMessagesOfMember(ctx, dbgen.ListScheduledMessagesOfMemberParams{
			SpaceID: spaceID, AuthorID: scope.Member.ID, AfterAt: position.At, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list scheduled messages: %w", err)
		}
		rows, more := page.Next(rows, size)
		if list.Items, err = s.presentScheduled(ctx, scope, rows); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(scheduledCursor{At: last.SendAt, ID: last.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// GetScheduledMessage returns one of the member's own scheduled messages; those of others are not there.
func (s *Service) GetScheduledMessage(ctx context.Context, accountID, spaceID, id uuid.UUID) (openapi.ScheduledMessage, error) {
	var result openapi.ScheduledMessage
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetScheduledMessage(ctx, dbgen.GetScheduledMessageParams{SpaceID: spaceID, ID: id, AuthorID: scope.Member.ID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load scheduled message: %w", err)
		}
		result, err = s.showScheduled(ctx, scope, row)
		return err
	})
	return result, err
}

// lockOwnScheduled returns one of the member's own scheduled messages for a change.
func lockOwnScheduled(ctx context.Context, scope *tenant.Scope, id uuid.UUID) (dbgen.ScheduledMessage, error) {
	row, err := scope.Queries.LockScheduledMessage(ctx, dbgen.LockScheduledMessageParams{SpaceID: scope.Space.ID, ID: id})
	if isNoRows(err) || (err == nil && row.AuthorID != scope.Member.ID) {
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("lock scheduled message: %w", err)
	}
	return row, nil
}

// UpdateScheduledMessage changes the text or the time of one's own scheduled message. A new time replaces the
// job and makes a failed message pending again; a time closer than a minute means now.
func (s *Service) UpdateScheduledMessage(ctx context.Context, accountID, spaceID, id uuid.UUID, ifMatch *string, body openapi.ScheduledMessageUpdate) (openapi.ScheduledMessage, error) {
	if body.Body == nil && body.SendAt == nil {
		return openapi.ScheduledMessage{}, apierror.InvalidRequest("nothing to change")
	}
	var text *string
	if body.Body != nil {
		// Whether the text may be empty depends on the files, as when editing a message.
		fields := &validate.Fields{}
		checked := fields.Text("body", *body.Body, 0, MaxMessageLength)
		if err := fields.Err(); err != nil {
			return openapi.ScheduledMessage{}, err
		}
		text = &checked
	}
	var sendAt *time.Time
	if body.SendAt != nil {
		at, err := s.sendAtFrom(*body.SendAt, true)
		if err != nil {
			return openapi.ScheduledMessage{}, err
		}
		sendAt = &at
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.ScheduledMessage{}, err
	}

	var result openapi.ScheduledMessage
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := lockOwnScheduled(ctx, scope, id)
		if err != nil {
			return err
		}
		if row.Version != version {
			return apierror.PreconditionFailed()
		}
		next := row.Body
		if text != nil {
			if err := s.checkScheduledText(ctx, scope, row, *text); err != nil {
				return err
			}
			next = *text
		}
		params := dbgen.UpdateScheduledMessageParams{SpaceID: spaceID, ID: id, Body: next}
		if sendAt != nil {
			if err := s.dropJob(ctx, scope, row.JobID); err != nil {
				return err
			}
			jobID, err := s.queueSend(ctx, scope, id, *sendAt)
			if err != nil {
				return err
			}
			params.SendAt, params.JobID = sendAt, &jobID
		}
		changed, err := scope.Queries.UpdateScheduledMessage(ctx, params)
		if err != nil {
			return fmt.Errorf("update scheduled message: %w", err)
		}
		if result, err = s.showScheduled(ctx, scope, changed); err != nil {
			return err
		}
		scheduledChanged(scope.Outbox, spaceID, scope.Member.ID)
		return nil
	})
	return result, err
}

// checkScheduledText checks a new text of a scheduled message as sending would: not empty without files, at most
// MaxMentionsPerMessage members, and everybody at once only for whom the space lets. Sending checks it again at
// the time.
func (s *Service) checkScheduledText(ctx context.Context, scope *tenant.Scope, row dbgen.ScheduledMessage, text string) error {
	if text == "" {
		files, err := scope.Queries.ListFilesOfScheduledMessages(ctx, dbgen.ListFilesOfScheduledMessagesParams{
			SpaceID: scope.Space.ID, ScheduledMessageIds: []uuid.UUID{row.ID},
		})
		if err != nil {
			return fmt.Errorf("load files of scheduled message: %w", err)
		}
		if len(files) == 0 {
			return invalidField("body", apierror.FieldRequired)
		}
	}
	conversation, err := scope.Queries.GetConversation(ctx, dbgen.GetConversationParams{SpaceID: scope.Space.ID, ID: row.ConversationID})
	if isNoRows(err) {
		// Gone or not visible: sending will say so at the time.
		return nil
	}
	if err != nil {
		return fmt.Errorf("load conversation: %w", err)
	}
	_, err = mayMention(ctx, scope, conversation, mentionsIn(text), nil)
	return err
}

// DeleteScheduledMessage deletes one's own scheduled message with its files.
func (s *Service) DeleteScheduledMessage(ctx context.Context, accountID, spaceID, id uuid.UUID) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := lockOwnScheduled(ctx, scope, id)
		if err != nil {
			return err
		}
		// Its files are gone at once; their objects stay for a while (DeletedFileRetention).
		err = scope.Queries.MarkFilesOfScheduledMessageDeleted(ctx, dbgen.MarkFilesOfScheduledMessageDeletedParams{SpaceID: spaceID, ScheduledMessageID: &id})
		if err != nil {
			return fmt.Errorf("delete files of scheduled message: %w", err)
		}
		if err := scope.Queries.DeleteScheduledMessage(ctx, dbgen.DeleteScheduledMessageParams{SpaceID: spaceID, ID: id}); err != nil {
			return fmt.Errorf("delete scheduled message: %w", err)
		}
		if err := s.dropJob(ctx, scope, row.JobID); err != nil {
			return err
		}
		scheduledChanged(scope.Outbox, spaceID, scope.Member.ID)
		return nil
	})
}

// forgetScheduled deletes the scheduled messages of a member who leaves the space, with their files: nothing is
// sent in their name any more. Deactivating keeps them; they fail at their time.
func forgetScheduled(ctx context.Context, queries *dbgen.Queries, spaceID, memberID uuid.UUID) error {
	// The rows before their files, as when one of them is sent.
	if _, err := queries.LockScheduledMessagesOfMember(ctx, dbgen.LockScheduledMessagesOfMemberParams{SpaceID: spaceID, AuthorID: memberID}); err != nil {
		return fmt.Errorf("lock scheduled messages of member: %w", err)
	}
	err := queries.MarkFilesOfMembersScheduledMessagesDeleted(ctx, dbgen.MarkFilesOfMembersScheduledMessagesDeletedParams{SpaceID: spaceID, AuthorID: memberID})
	if err != nil {
		return fmt.Errorf("delete files of scheduled messages: %w", err)
	}
	if err := queries.DeleteScheduledMessagesOfMember(ctx, dbgen.DeleteScheduledMessagesOfMemberParams{SpaceID: spaceID, AuthorID: memberID}); err != nil {
		return fmt.Errorf("delete scheduled messages of member: %w", err)
	}
	return nil
}

// dropScheduledOfConversation deletes what was to be sent into a channel that is being deleted, as its messages
// go, and tells the authors. The files stay with the channel, which marks them deleted when it is removed.
func dropScheduledOfConversation(ctx context.Context, queries *dbgen.Queries, outbox *tenant.Outbox, spaceID, conversationID uuid.UUID) error {
	authors, err := queries.DeleteScheduledMessagesOfConversation(ctx, dbgen.DeleteScheduledMessagesOfConversationParams{SpaceID: spaceID, ConversationID: conversationID})
	if err != nil {
		return fmt.Errorf("delete scheduled messages of channel: %w", err)
	}
	slices.SortFunc(authors, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	for _, author := range slices.Compact(authors) {
		scheduledChanged(outbox, spaceID, author)
	}
	return nil
}

// ScheduledSendWorker sends a scheduled message at its time.
type ScheduledSendWorker struct {
	river.WorkerDefaults[ScheduledSendArgs]
	service *Service
}

func NewScheduledSendWorker(service *Service) *ScheduledSendWorker {
	return &ScheduledSendWorker{service: service}
}

func (w *ScheduledSendWorker) Timeout(*river.Job[ScheduledSendArgs]) time.Duration {
	return scheduledSendTimeout
}

func (w *ScheduledSendWorker) Work(ctx context.Context, job *river.Job[ScheduledSendArgs]) error {
	failure, err := w.service.sendScheduled(ctx, job.Args, job.ID)
	if err != nil {
		if !queue.LastAttempt(ctx, job.JobRow) {
			return err
		}
		// The last attempt: the author learns that the message did not go out instead of waiting for it.
		slog.ErrorContext(ctx, "scheduled message could not be sent", "spaceId", job.Args.SpaceID,
			"scheduledMessageId", job.Args.ScheduledMessageID, "error", err)
		failure = openapi.ScheduledMessageFailureError
	}
	if failure == "" {
		return nil
	}
	// The time of the attempt may be up; marking the message gets its own.
	failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), scheduledFailTimeout)
	defer cancel()
	err = w.service.failScheduled(failCtx, job.Args, job.ID, failure)
	if err != nil && job.Attempt >= job.MaxAttempts {
		// Discarded, the job would leave the message pending for good. A snooze counts no attempt: the job comes
		// back until the database answers, and then sends the message or marks it.
		slog.ErrorContext(ctx, "scheduled message could not be marked as failed", "spaceId", job.Args.SpaceID,
			"scheduledMessageId", job.Args.ScheduledMessageID, "error", err)
		return river.JobSnooze(scheduledFailRetry)
	}
	return err
}

// dueFor reports whether the job is the one that sends the row now: the row waits, and a new time has not
// handed it to another job.
func dueFor(row dbgen.ScheduledMessage, jobID int64) bool {
	return row.State == scheduledPending && row.JobID != nil && *row.JobID == jobID
}

// sendScheduled sends a scheduled message as its author, through the same steps as a message sent now, and
// deletes it in the transaction of the sending. It returns why sending refused it; an error is one that another
// attempt may get past. A row that is gone or no longer due is nothing to do.
func (s *Service) sendScheduled(ctx context.Context, args ScheduledSendArgs, jobID int64) (openapi.ScheduledMessageFailure, error) {
	entered := false
	err := s.tenants.InSpace(ctx, tenant.Person(args.AccountID), args.SpaceID, tenant.Live, func(scope *tenant.Scope) error {
		live, err := scope.Queries.IsAccountLive(ctx, args.AccountID)
		if err != nil {
			return fmt.Errorf("check account: %w", err)
		}
		if !live {
			// Being deleted: the memberships stay until account_delete takes them, the messages go with them.
			return apierror.NotFound()
		}
		entered = true
		spaceID := scope.Space.ID
		row, err := scope.Queries.GetScheduledMessage(ctx, dbgen.GetScheduledMessageParams{SpaceID: spaceID, ID: args.ScheduledMessageID, AuthorID: scope.Member.ID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load scheduled message: %w", err)
		}
		if !dueFor(row, jobID) {
			return nil
		}
		// The conversation before the row, as sending locks it and as a change by the author waits for it.
		if _, _, err := lock(ctx, scope, row.ConversationID); err != nil {
			return refusedAs(openapi.ScheduledMessageFailureNoAccess, err)
		}
		row, err = scope.Queries.LockScheduledMessage(ctx, dbgen.LockScheduledMessageParams{SpaceID: spaceID, ID: args.ScheduledMessageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock scheduled message: %w", err)
		}
		if !dueFor(row, jobID) {
			return nil
		}
		files, err := scope.Queries.ListFilesOfScheduledMessages(ctx, dbgen.ListFilesOfScheduledMessagesParams{SpaceID: spaceID, ScheduledMessageIds: []uuid.UUID{row.ID}})
		if err != nil {
			return fmt.Errorf("load files of scheduled message: %w", err)
		}
		attachments := make([]uuid.UUID, 0, len(files))
		for _, file := range files {
			attachments = append(attachments, file.ID)
		}
		ready, err := preparePost(Post{
			ClientID: row.ClientID, Body: row.Body, ThreadRootID: row.ThreadRootID, Attachments: attachments,
			AlsoInConversation: row.AlsoInConversation, scheduled: &row.ID, via: row.Via,
			Priority: (*openapi.MessagePriority)(row.Priority), AcknowledgementRequested: row.AcknowledgementRequested,
		})
		if err != nil {
			return refusedAs(openapi.ScheduledMessageFailureInvalid, err)
		}
		if _, _, err := s.send(ctx, scope, row.ConversationID, ready); err != nil {
			return err
		}
		if err := scope.Queries.DeleteScheduledMessage(ctx, dbgen.DeleteScheduledMessageParams{SpaceID: spaceID, ID: row.ID}); err != nil {
			return fmt.Errorf("delete sent scheduled message: %w", err)
		}
		scheduledChanged(scope.Outbox, spaceID, scope.Member.ID)
		return nil
	})
	if err == nil {
		return "", nil
	}
	var refused *apierror.Error
	if !entered {
		// Before anything: the account is no active member of the space any more or is being deleted, or the space
		// is deleted.
		if errors.As(err, &refused) {
			return openapi.ScheduledMessageFailureNotMember, nil
		}
		return "", err
	}
	var refusal *sendRefusal
	if errors.As(err, &refusal) {
		return refusal.failure, nil
	}
	if errors.As(err, &refused) {
		return openapi.ScheduledMessageFailureError, nil
	}
	return "", err
}

// failScheduled marks a scheduled message as failed and tells its author, unless it has been deleted or given a
// new time meanwhile. It acts for the system: the author may no longer be an active member.
func (s *Service) failScheduled(ctx context.Context, args ScheduledSendArgs, jobID int64, failure openapi.ScheduledMessageFailure) error {
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		row, err := scope.Queries.LockScheduledMessage(ctx, dbgen.LockScheduledMessageParams{SpaceID: args.SpaceID, ID: args.ScheduledMessageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock scheduled message: %w", err)
		}
		if !dueFor(row, jobID) {
			return nil
		}
		code := string(failure)
		if _, err := scope.Queries.FailScheduledMessage(ctx, dbgen.FailScheduledMessageParams{SpaceID: args.SpaceID, ID: row.ID, Failure: &code}); err != nil {
			return fmt.Errorf("mark scheduled message as failed: %w", err)
		}
		scheduledChanged(scope.Outbox, args.SpaceID, row.AuthorID)
		return nil
	})
	// The space went for good and took the message with it.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
