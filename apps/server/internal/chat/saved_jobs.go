package chat

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// SavedReminderArgs reminds a member of a message they saved, at the time they chose (docs/specification.md 3.31). api
// inserts the job in the transaction that sets the time; the entry names the job that is due, and any other does nothing.
// While the account is quiet, the job moves itself to the end of that time (3.14).
type SavedReminderArgs struct {
	SpaceID  uuid.UUID `json:"spaceId"`
	MemberID uuid.UUID `json:"memberId"`
	// MessageID is the message; without one, the job reminds the member of everything that waits for the end of a quiet
	// time: api inserts it when the person ends one early (internal/accounts). A worker of the previous release finds no
	// such entry and does nothing.
	MessageID uuid.UUID `json:"messageId,omitzero"`
}

// AfterQuiet is how long after the end of a quiet time the reminders come that waited for it: a pod whose clock is a
// little behind would still take the account for quiet and drop the push, or tell a browser so.
const AfterQuiet = 2 * time.Second

func (SavedReminderArgs) Kind() string { return "saved_message_reminder" }

func (SavedReminderArgs) InsertOpts() river.InsertOpts {
	// As for the notification of a message: after about an hour the job gives up. The entry counts as due all the same.
	return NotifyArgs{}.InsertOpts()
}

// SavedReminderWorker reminds with what NotifyWorker knows: where the member is, and whether there is Web Push.
type SavedReminderWorker struct {
	river.WorkerDefaults[SavedReminderArgs]
	notify *NotifyWorker
}

func NewSavedReminderWorker(notify *NotifyWorker) *SavedReminderWorker {
	return &SavedReminderWorker{notify: notify}
}

func (w *SavedReminderWorker) Timeout(*river.Job[SavedReminderArgs]) time.Duration {
	return notifyTimeout
}

// remindedBy reports whether the job is the one that reminds the member of the entry: another time has not replaced it.
func remindedBy(row dbgen.SavedMessage, jobID int64) bool {
	return row.JobID != nil && *row.JobID == jobID
}

func (w *SavedReminderWorker) Work(ctx context.Context, job *river.Job[SavedReminderArgs]) error {
	due, member, err := w.due(ctx, job.Args, job.ID)
	if err != nil || len(due) == 0 {
		return err
	}
	// Outside a transaction, as for every message: the presence store may take its time.
	asked := []candidate{member}
	w.notify.locate(ctx, job.Args.SpaceID, posted{message: due[0].message}, asked)
	for _, entry := range due {
		wait, err := w.remind(ctx, job.Args, entry, asked[0])
		if err != nil {
			return err
		}
		if wait > 0 {
			return river.JobSnooze(wait)
		}
	}
	return nil
}

// dueReminder is an entry whose reminder is due: its message and the job the entry names.
type dueReminder struct {
	message dbgen.Message
	jobID   int64
}

// due reads what the job reminds of and whom: of nothing if the entry is gone or names another job, or the space is
// deleted. A member who is not active any more is not reminded, and their entry stays as it is: it counts as due by its
// time once they are back.
func (w *SavedReminderWorker) due(ctx context.Context, args SavedReminderArgs, jobID int64) ([]dueReminder, candidate, error) {
	var due []dueReminder
	var member candidate
	err := w.notify.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		due, member = nil, candidate{}
		if scope.Space.DeletedAt != nil {
			return nil
		}
		entries, err := w.entries(ctx, scope, args, jobID)
		if err != nil || len(entries) == 0 {
			return err
		}
		found, err := scope.Queries.GetReminderRecipient(ctx, dbgen.GetReminderRecipientParams{SpaceID: args.SpaceID, MemberID: args.MemberID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load member to remind: %w", err)
		}
		due = entries
		member = candidate{
			memberID: args.MemberID, accountID: found.AccountID, push: found.NotifyPush && found.HasPush,
			email: found.NotifyEmail, status: openapi.Offline,
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil, candidate{}, nil
	}
	return due, member, err
}

// unfinished are the states of a job that has not come to its end.
var unfinished = []rivertype.JobState{
	rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRetryable, rivertype.JobStateRunning, rivertype.JobStateScheduled,
}

// entries reads the entry the job is for, or all that wait.
func (w *SavedReminderWorker) entries(ctx context.Context, scope *tenant.Scope, args SavedReminderArgs, jobID int64) ([]dueReminder, error) {
	if args.MessageID == uuid.Nil {
		rows, err := scope.Queries.ListDueReminders(ctx, dbgen.ListDueRemindersParams{SpaceID: args.SpaceID, MemberID: args.MemberID})
		if err != nil {
			return nil, fmt.Errorf("list due reminders: %w", err)
		}
		if len(rows) == 0 {
			return nil, nil
		}
		// An entry still names a job that ended without reminding: the member was not active, the Space deleted, or the job
		// gave up. That reminder does not come any more, however long ago it was.
		jobs := make([]int64, len(rows))
		for i, row := range rows {
			jobs[i] = row.JobID
		}
		found, err := w.notify.service.jobs.JobListTx(ctx, scope.Tx, river.NewJobListParams().IDs(jobs...).States(unfinished...).First(len(jobs)))
		if err != nil {
			return nil, fmt.Errorf("list jobs of due reminders: %w", err)
		}
		waits := make(map[int64]bool, len(found.Jobs))
		for _, job := range found.Jobs {
			waits[job.ID] = true
		}
		var entries []dueReminder
		for _, row := range rows {
			if waits[row.JobID] {
				entries = append(entries, dueReminder{message: row.Message, jobID: row.JobID})
			}
		}
		return entries, nil
	}
	row, err := scope.Queries.GetSavedMessage(ctx, dbgen.GetSavedMessageParams(args.key(args.MessageID)))
	if isNoRows(err) || (err == nil && !remindedBy(row, jobID)) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load saved message: %w", err)
	}
	message, err := scope.Queries.GetMessageByID(ctx, dbgen.GetMessageByIDParams{SpaceID: args.SpaceID, ID: args.MessageID})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load message: %w", err)
	}
	return []dueReminder{{message: message, jobID: jobID}}, nil
}

func (a SavedReminderArgs) key(message uuid.UUID) dbgen.LockSavedMessageParams {
	return dbgen.LockSavedMessageParams{SpaceID: a.SpaceID, MemberID: a.MemberID, MessageID: message}
}

// afterQuiet returns how long a reminder still waits because of the quiet times of the account: until AfterQuiet has
// passed since the end, also for one that falls due right at the end. ended is when the last one ended, for a reminder
// that does not wait. An end by hand is over for every pod that reads it, and its moment counts even where the clock that
// noted it is ahead of this one.
func afterQuiet(rules quiet.Rules, timeZone string, now time.Time) (wait time.Duration, ended *time.Time) {
	state := rules.At(now, timeZone)
	if state.Quiet() {
		return state.Until.Sub(now) + AfterQuiet, nil
	}
	if byHand := rules.EndedAt; byHand != nil && (state.Ended == nil || !byHand.Before(*state.Ended)) {
		return 0, byHand
	}
	if state.Ended == nil {
		return 0, nil
	}
	return max(0, state.Ended.Add(AfterQuiet).Sub(now)), state.Ended
}

// remind notifies the member and settles the entry, in one transaction: a repeated run finds the entry without its job
// and does nothing. The locks are those of tell, with the entry before its notification. If the account is quiet, nothing
// is stored: wait is how long the job has to, and the entry keeps it until then.
func (w *SavedReminderWorker) remind(ctx context.Context, args SavedReminderArgs, entry dueReminder, member candidate) (wait time.Duration, err error) {
	s, message, key := w.notify.service, entry.message, args.key(entry.message.ID)
	err = s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		wait = 0
		if scope.Space.DeletedAt != nil {
			return nil
		}
		// Whatever is gone by now took the entry along; whoever is about to delete it waits.
		_, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: args.SpaceID, ID: message.ConversationID})
		if err == nil {
			_, err = scope.Queries.HoldMessage(ctx, dbgen.HoldMessageParams{SpaceID: args.SpaceID, ConversationID: message.ConversationID, ID: message.ID})
		}
		if err == nil {
			_, err = scope.Queries.HoldMembership(ctx, dbgen.HoldMembershipParams{SpaceID: args.SpaceID, ID: args.MemberID})
		}
		var row dbgen.SavedMessage
		if err == nil {
			row, err = scope.Queries.LockSavedMessage(ctx, key)
		}
		if isNoRows(err) || (err == nil && !remindedBy(row, entry.jobID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("hold saved message: %w", err)
		}
		// Asked here and not with the recipient: a quiet time may have begun or ended since.
		account, err := scope.Queries.GetReminderRecipient(ctx, dbgen.GetReminderRecipientParams{SpaceID: args.SpaceID, MemberID: args.MemberID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load quiet time of member: %w", err)
		}
		now := s.now()
		var ended *time.Time
		if wait, ended = afterQuiet(account.Quiet, account.TimeZone, now); wait > 0 {
			// The entry counts as due from now on: the counters go on during a quiet time.
			savedChanged(scope.Outbox, args.SpaceID, args.MemberID)
			return nil
		}
		mail := member.email && member.status != openapi.Online
		// A reply that was also sent to the conversation is spoken of where it stands there, as when it notified.
		rootID, seq := placeOf(message)
		createdAt, err := scope.Queries.AddReminderNotification(ctx, dbgen.AddReminderNotificationParams{
			SpaceID: args.SpaceID, MemberID: args.MemberID, MessageID: message.ID, ConversationID: message.ConversationID,
			ThreadRootID: rootID, Seq: seq, MailPending: mail, QuietEnded: ended,
		})
		if isNoRows(err) {
			// No longer in the conversation: a pod of the previous release, which knows no entries, took them out of it.
			return nil
		}
		if err != nil {
			return fmt.Errorf("store reminder: %w", err)
		}
		if err := scope.Queries.SettleSavedMessageReminder(ctx, dbgen.SettleSavedMessageReminderParams(key)); err != nil {
			return fmt.Errorf("settle reminder: %w", err)
		}
		savedChanged(scope.Outbox, args.SpaceID, args.MemberID)
		scope.Emit(events.ToMember(args.SpaceID, args.MemberID), openapi.NotificationEvent{
			Type: openapi.NotificationCreated, SpaceId: args.SpaceID, ConversationId: message.ConversationID,
			MessageId: message.ID, Kind: openapi.NotificationKindReminder, CreatedAt: &createdAt,
		})
		if mail {
			digest := DigestArgs{SpaceID: args.SpaceID, MemberID: args.MemberID}
			if _, err := s.jobs.InsertTx(ctx, scope.Tx, digest, &river.InsertOpts{ScheduledAt: now.Add(DigestDelay)}); err != nil {
				return fmt.Errorf("queue e-mail about reminder: %w", err)
			}
		}
		if w.notify.push && member.push && member.status == openapi.Offline {
			return push.Wake(ctx, s.jobs, scope.Tx, []uuid.UUID{member.accountID})
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return 0, nil
	}
	return wait, err
}
