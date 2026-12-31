package chat

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// MaxSavedMessagesPerMember is how many messages a member may have saved in a space. Clients read it from x-limits of
// openapi/openapi.yaml; a test keeps both in step. How far ahead a reminder may be is as for scheduled messages.
const MaxSavedMessagesPerMember = 500

// jobsPerDrop is how many jobs one statement takes back: a channel may take along the reminders of all its members.
const jobsPerDrop = 1000

// savedCursor is the position in the list of what a member has saved: the last entry of a page.
type savedCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

// savedChanged tells the member that what they have saved in the space is different now; the event carries nothing, the
// browser loads the entries (docs/specification.md 5.8). Nobody else hears of it.
func savedChanged(outbox *tenant.Outbox, spaceID, memberID uuid.UUID) {
	outbox.Emit(events.ToMember(spaceID, memberID), openapi.SavedChangedEvent{Type: openapi.SavedChanged, SpaceId: spaceID})
}

// reminderDue reports whether the time of an entry's reminder has come: its job has reminded the member, or is about to.
func reminderDue(row dbgen.SavedMessage, now time.Time) bool {
	return row.RemindAt != nil && (row.JobID == nil || !row.RemindAt.After(now))
}

// savedEtag names the state of an entry. An entry that was removed and saved again counts its versions from the start: the
// moment it was saved tells the two apart, so that nobody changes the new one from what they saw of the old.
func savedEtag(row dbgen.SavedMessage) string {
	return fmt.Sprintf(`"%d-%d"`, row.SavedAt.UnixMicro(), row.Version)
}

func (s *Service) savedView(row dbgen.SavedMessage, message openapi.Message) openapi.SavedMessage {
	return openapi.SavedMessage{
		Message: message, SavedAt: row.SavedAt, RemindAt: row.RemindAt, Due: reminderDue(row, s.now()), Etag: savedEtag(row),
	}
}

// ListSavedMessages returns a page of what the member has saved in a space, the latest first; with due, only the entries
// whose reminder is due, or only the others.
func (s *Service) ListSavedMessages(ctx context.Context, accountID, spaceID uuid.UUID, due *bool, cursor *string, limit *int) (openapi.SavedMessageList, error) {
	var list openapi.SavedMessageList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	// Before everything: later than any entry, behind any id.
	position := savedCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), ID: uuid.Max}
	if err := page.Decode(cursor, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no year beyond its range; a cursor the server handed out never has one.
	if year := position.At.Year(); year < 1 || year > 9999 {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SavedMessageList{Items: []openapi.SavedMessage{}}
		rows, err := scope.Queries.ListSavedMessages(ctx, dbgen.ListSavedMessagesParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, BeforeAt: position.At, BeforeID: position.ID,
			Due: due, AtTime: s.now(), MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list saved messages: %w", err)
		}
		rows, more := page.Next(rows, size)
		messages := make([]dbgen.Message, 0, len(rows))
		for _, row := range rows {
			messages = append(messages, row.Message)
		}
		shown, err := s.present(ctx, scope, messages)
		if err != nil {
			return err
		}
		for i, row := range rows {
			list.Items = append(list.Items, s.savedView(row.SavedMessage, shown[i]))
		}
		if more {
			last := rows[len(rows)-1].SavedMessage
			if list.NextCursor, err = page.Encode(savedCursor{At: last.SavedAt, ID: last.MessageID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// ListSavedMessageMarks returns all entries of the member in a space without their messages: there are at most
// MaxSavedMessagesPerMember.
func (s *Service) ListSavedMessageMarks(ctx context.Context, accountID, spaceID uuid.UUID) (openapi.SavedMessageMarkList, error) {
	var list openapi.SavedMessageMarkList
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.SavedMessageMarkList{Items: []openapi.SavedMessageMark{}}
		rows, err := scope.Queries.ListSavedMessageMarks(ctx, dbgen.ListSavedMessageMarksParams{
			SpaceID: spaceID, MemberID: scope.Member.ID, MaxRows: MaxSavedMessagesPerMember,
		})
		if err != nil {
			return fmt.Errorf("list marks of saved messages: %w", err)
		}
		now := s.now()
		for _, row := range rows {
			list.Items = append(list.Items, openapi.SavedMessageMark{
				MessageId: row.MessageID, ConversationId: row.ConversationID, RemindAt: row.RemindAt,
				Due: reminderDue(row, now), Etag: savedEtag(row),
			})
		}
		return nil
	})
	return list, err
}

// savedMessage returns a message the member could save, as it is stored: one of a conversation they belong to that is
// not deleted. Everything else does not exist for them. The caller holds the conversation where that has to last.
func savedMessage(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID) (dbgen.Message, error) {
	message, err := scope.Queries.GetMessageByID(ctx, dbgen.GetMessageByIDParams{SpaceID: scope.Space.ID, ID: messageID})
	if isNoRows(err) || (err == nil && message.DeletedAt != nil) {
		return message, apierror.NotFound()
	}
	if err != nil {
		return message, fmt.Errorf("load message: %w", err)
	}
	_, own, err := find(ctx, scope, message.ConversationID)
	if err != nil {
		return message, err
	}
	if own == nil {
		return message, apierror.NotFound()
	}
	return message, nil
}

// GetSavedMessage returns one entry of the member; those of others are not there.
func (s *Service) GetSavedMessage(ctx context.Context, accountID, spaceID, messageID uuid.UUID) (openapi.SavedMessage, error) {
	var result openapi.SavedMessage
	err := s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		row, err := scope.Queries.GetSavedMessage(ctx, dbgen.GetSavedMessageParams{SpaceID: spaceID, MemberID: scope.Member.ID, MessageID: messageID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load saved message: %w", err)
		}
		message, err := savedMessage(ctx, scope, messageID)
		if err != nil {
			return err
		}
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		result = s.savedView(row, shown)
		return nil
	})
	return result, err
}

// remindAtFrom reads the reminder a request asks for, nil for none. PostgreSQL keeps microseconds, and so does the
// answer.
func remindAtFrom(update openapi.ReminderUpdate) (*time.Time, error) {
	if !update.Given() {
		return nil, nil
	}
	at, err := update.Time()
	if err != nil {
		return nil, invalidField("remindAt", apierror.FieldInvalid)
	}
	if at == nil {
		return nil, nil
	}
	kept := at.UTC().Truncate(time.Microsecond)
	return &kept, nil
}

// remindable refuses a new time that is not as far ahead as that of a scheduled message has to be.
func (s *Service) remindable(at *time.Time) error {
	if now := s.now(); at != nil && (at.Before(now.Add(scheduleMinAhead)) || at.After(now.Add(scheduleMaxAhead))) {
		return invalidField("remindAt", apierror.FieldInvalid)
	}
	return nil
}

// queueReminder inserts the job that reminds the member of an entry at a time and returns its number for the row; nil
// for no reminder.
func (s *Service) queueReminder(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, at *time.Time) (*int64, error) {
	if at == nil {
		return nil, nil
	}
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, SavedReminderArgs{
		SpaceID: scope.Space.ID, MemberID: scope.Member.ID, MessageID: messageID,
	}, &river.InsertOpts{ScheduledAt: *at})
	if err != nil {
		return nil, fmt.Errorf("queue reminder of saved message: %w", err)
	}
	return &queued.Job.ID, nil
}

// PutSavedMessage saves a message for the member, or sets or takes away the reminder of an entry that is there
// (docs/specification.md 3.31). created says which. Without a reminder in the request, an entry stays as it is; changing
// one needs the version that was read, except where it already is what the request asks for: a repeated call then finds
// its own result.
func (s *Service) PutSavedMessage(ctx context.Context, accountID, spaceID, messageID uuid.UUID, ifMatch *string, body openapi.SavedMessageUpdate) (openapi.SavedMessage, bool, error) {
	remindAt, err := remindAtFrom(body.RemindAt)
	if err != nil {
		return openapi.SavedMessage{}, false, err
	}
	var result openapi.SavedMessage
	var created bool
	err = s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		result, created = openapi.SavedMessage{}, false
		// One after the other per member: the limit holds for two at once, and one of them finds the entry of the other.
		if err := scope.Queries.LineUpForSaving(ctx, scope.Member.ID.String()); err != nil {
			return fmt.Errorf("line up for saving: %w", err)
		}
		message, err := savedMessage(ctx, scope, messageID)
		if err != nil {
			return err
		}
		row, err := scope.Queries.GetSavedMessage(ctx, dbgen.GetSavedMessageParams{SpaceID: spaceID, MemberID: scope.Member.ID, MessageID: messageID})
		switch {
		case isNoRows(err):
			if ifMatch != nil {
				// The entry whose state was read is gone.
				return apierror.PreconditionFailed()
			}
			if err := s.remindable(remindAt); err != nil {
				return err
			}
			if err := notSelfDeleting(ctx, scope, message); err != nil {
				return err
			}
			if row, err = s.saveMessage(ctx, scope, message, remindAt); err != nil {
				return err
			}
			created = true
		case err != nil:
			return fmt.Errorf("load saved message: %w", err)
		case body.RemindAt.Given():
			if row, err = s.changeReminder(ctx, scope, messageID, ifMatch, remindAt); err != nil {
				return err
			}
		}
		shown, err := s.show(ctx, scope, message)
		if err != nil {
			return err
		}
		result = s.savedView(row, shown)
		return nil
	})
	return result, created, err
}

// saveMessage stores a new entry. It holds what the entry depends on before it writes: whoever takes the member out of
// the conversation or the space, deletes the message or the channel waits and takes the entry along, or was first and is
// seen here.
func (s *Service) saveMessage(ctx context.Context, scope *tenant.Scope, message dbgen.Message, remindAt *time.Time) (dbgen.SavedMessage, error) {
	var row dbgen.SavedMessage
	spaceID, memberID := scope.Space.ID, scope.Member.ID
	_, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: spaceID, ID: message.ConversationID})
	if err == nil {
		_, err = scope.Queries.HoldMessage(ctx, dbgen.HoldMessageParams{SpaceID: spaceID, ConversationID: message.ConversationID, ID: message.ID})
	}
	if err == nil {
		_, err = scope.Queries.HoldMembership(ctx, dbgen.HoldMembershipParams{SpaceID: spaceID, ID: memberID})
	}
	if isNoRows(err) {
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("hold message to save: %w", err)
	}
	if own, err := membershipOf(ctx, scope.Queries, spaceID, message.ConversationID, memberID); err != nil {
		return row, err
	} else if own == nil {
		return row, apierror.NotFound()
	}
	count, err := scope.Queries.CountSavedMessagesOfMember(ctx, dbgen.CountSavedMessagesOfMemberParams{SpaceID: spaceID, MemberID: memberID})
	if err != nil {
		return row, fmt.Errorf("count saved messages: %w", err)
	}
	if count >= MaxSavedMessagesPerMember {
		return row, apierror.LimitReached("the member has saved as many messages as allowed")
	}
	jobID, err := s.queueReminder(ctx, scope, message.ID, remindAt)
	if err != nil {
		return row, err
	}
	row, err = scope.Queries.CreateSavedMessage(ctx, dbgen.CreateSavedMessageParams{
		SpaceID: spaceID, MemberID: memberID, MessageID: message.ID, ConversationID: message.ConversationID,
		RemindAt: remindAt, JobID: jobID,
	})
	if err != nil {
		return row, fmt.Errorf("save message: %w", err)
	}
	savedChanged(scope.Outbox, spaceID, memberID)
	return row, nil
}

// changeReminder gives an entry another time or none. The job of the old time goes with it, and so does what the member
// was reminded of before.
func (s *Service) changeReminder(ctx context.Context, scope *tenant.Scope, messageID uuid.UUID, ifMatch *string, remindAt *time.Time) (dbgen.SavedMessage, error) {
	key := dbgen.LockSavedMessageParams{SpaceID: scope.Space.ID, MemberID: scope.Member.ID, MessageID: messageID}
	row, err := scope.Queries.LockSavedMessage(ctx, key)
	if isNoRows(err) {
		// Gone with its message or the access to it: the member's own changes line up.
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("lock saved message: %w", err)
	}
	if (row.RemindAt == nil) == (remindAt == nil) && (remindAt == nil || row.RemindAt.Equal(*remindAt)) {
		return row, nil
	}
	if err := s.remindable(remindAt); err != nil {
		return row, err
	}
	if ifMatch == nil || strings.TrimSpace(*ifMatch) == "" {
		return row, apierror.PreconditionRequired()
	}
	if strings.TrimSpace(*ifMatch) != savedEtag(row) {
		return row, apierror.PreconditionFailed()
	}
	if err := scope.Queries.DeleteReminderNotification(ctx, dbgen.DeleteReminderNotificationParams(key)); err != nil {
		return row, fmt.Errorf("remove notification of reminder: %w", err)
	}
	if err := s.dropJob(ctx, scope, row.JobID); err != nil {
		return row, err
	}
	jobID, err := s.queueReminder(ctx, scope, messageID, remindAt)
	if err != nil {
		return row, err
	}
	row, err = scope.Queries.SetSavedMessageReminder(ctx, dbgen.SetSavedMessageReminderParams{
		RemindAt: remindAt, JobID: jobID, SpaceID: key.SpaceID, MemberID: key.MemberID, MessageID: messageID,
	})
	if err != nil {
		return row, fmt.Errorf("change reminder of saved message: %w", err)
	}
	savedChanged(scope.Outbox, key.SpaceID, key.MemberID)
	return row, nil
}

// DeleteSavedMessage removes an entry of the member with its reminder: they are done with the message.
func (s *Service) DeleteSavedMessage(ctx context.Context, accountID, spaceID, messageID uuid.UUID) error {
	return s.tenants.InSpace(ctx, tenant.Person(accountID), spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Queries.LineUpForSaving(ctx, scope.Member.ID.String()); err != nil {
			return fmt.Errorf("line up for saving: %w", err)
		}
		key := dbgen.LockSavedMessageParams{SpaceID: spaceID, MemberID: scope.Member.ID, MessageID: messageID}
		row, err := scope.Queries.LockSavedMessage(ctx, key)
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("lock saved message: %w", err)
		}
		if err := scope.Queries.DeleteSavedMessage(ctx, dbgen.DeleteSavedMessageParams(key)); err != nil {
			return fmt.Errorf("remove saved message: %w", err)
		}
		if err := scope.Queries.DeleteReminderNotification(ctx, dbgen.DeleteReminderNotificationParams(key)); err != nil {
			return fmt.Errorf("remove notification of reminder: %w", err)
		}
		if err := s.dropJob(ctx, scope, row.JobID); err != nil {
			return err
		}
		savedChanged(scope.Outbox, spaceID, scope.Member.ID)
		return nil
	})
}

// savedGone follows up entries that went with the access to their messages: their jobs are taken back, and the members
// they belonged to hear of it.
func (s *Service) savedGone(ctx context.Context, tx pgx.Tx, outbox *tenant.Outbox, spaceID uuid.UUID, gone []dbgen.SavedMessage) error {
	if err := s.dropReminders(ctx, tx, gone); err != nil {
		return err
	}
	members := make([]uuid.UUID, 0, len(gone))
	for _, row := range gone {
		members = append(members, row.MemberID)
	}
	slices.SortFunc(members, compareIDs)
	for _, memberID := range slices.Compact(members) {
		savedChanged(outbox, spaceID, memberID)
	}
	return nil
}

// dropReminders deletes the jobs of entries that are gone. One that is running right now stays, as in dropJob: it finds
// no entry any more.
func (s *Service) dropReminders(ctx context.Context, tx pgx.Tx, gone []dbgen.SavedMessage) error {
	var jobs []int64
	for _, row := range gone {
		if row.JobID != nil {
			jobs = append(jobs, *row.JobID)
		}
	}
	for ids := range slices.Chunk(jobs, jobsPerDrop) {
		if _, err := s.jobs.JobDeleteManyTx(ctx, tx, river.NewJobDeleteManyParams().IDs(ids...).First(jobsPerDrop)); err != nil {
			return fmt.Errorf("drop reminders of saved messages: %w", err)
		}
	}
	return nil
}
