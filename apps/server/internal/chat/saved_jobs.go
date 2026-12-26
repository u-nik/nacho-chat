package chat

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// SavedReminderArgs reminds a member of a message they saved, at the time they chose (docs/specification.md 3.31). api
// inserts the job in the transaction that sets the time; the entry names the job that is due, and any other does nothing.
type SavedReminderArgs struct {
	SpaceID   uuid.UUID `json:"spaceId"`
	MemberID  uuid.UUID `json:"memberId"`
	MessageID uuid.UUID `json:"messageId"`
}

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
	message, member, err := w.recipient(ctx, job.Args, job.ID)
	if err != nil || member == nil {
		return err
	}
	// Outside a transaction, as for every message: the presence store may take its time.
	asked := []candidate{*member}
	w.notify.locate(ctx, job.Args.SpaceID, posted{message: message}, asked)
	return w.remind(ctx, job.Args, job.ID, message, asked[0])
}

// recipient reads whom the job reminds and of which message: nobody (nil) if the entry is gone or names another job, or
// the space is deleted. A member who is not active any more is not reminded, and their entry stays as it is: it counts as
// due by its time once they are back.
func (w *SavedReminderWorker) recipient(ctx context.Context, args SavedReminderArgs, jobID int64) (dbgen.Message, *candidate, error) {
	var message dbgen.Message
	var member *candidate
	err := w.notify.service.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		message, member = dbgen.Message{}, nil
		if scope.Space.DeletedAt != nil {
			return nil
		}
		row, err := scope.Queries.GetSavedMessage(ctx, dbgen.GetSavedMessageParams(args.key()))
		if isNoRows(err) || (err == nil && !remindedBy(row, jobID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load saved message: %w", err)
		}
		message, err = scope.Queries.GetMessageByID(ctx, dbgen.GetMessageByIDParams{SpaceID: args.SpaceID, ID: args.MessageID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load message: %w", err)
		}
		found, err := scope.Queries.GetReminderRecipient(ctx, dbgen.GetReminderRecipientParams{SpaceID: args.SpaceID, MemberID: args.MemberID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("load member to remind: %w", err)
		}
		member = &candidate{
			memberID: args.MemberID, accountID: found.AccountID, push: found.NotifyPush && found.HasPush,
			email: found.NotifyEmail, status: openapi.Offline,
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return message, nil, nil
	}
	return message, member, err
}

func (a SavedReminderArgs) key() dbgen.LockSavedMessageParams {
	return dbgen.LockSavedMessageParams{SpaceID: a.SpaceID, MemberID: a.MemberID, MessageID: a.MessageID}
}

// remind notifies the member and settles the entry, in one transaction: a repeated run finds the entry without its job
// and does nothing. The locks are those of tell, with the entry before its notification.
func (w *SavedReminderWorker) remind(ctx context.Context, args SavedReminderArgs, jobID int64, message dbgen.Message, member candidate) error {
	s := w.notify.service
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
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
			row, err = scope.Queries.LockSavedMessage(ctx, args.key())
		}
		if isNoRows(err) || (err == nil && !remindedBy(row, jobID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("hold saved message: %w", err)
		}
		mail := member.email && member.status != openapi.Online
		// A reply that was also sent to the conversation is spoken of where it stands there, as when it notified.
		rootID, seq := placeOf(message)
		createdAt, err := scope.Queries.AddReminderNotification(ctx, dbgen.AddReminderNotificationParams{
			SpaceID: args.SpaceID, MemberID: args.MemberID, MessageID: message.ID, ConversationID: message.ConversationID,
			ThreadRootID: rootID, Seq: seq, MailPending: mail,
		})
		if isNoRows(err) {
			// No longer in the conversation: a pod of the previous release, which knows no entries, took them out of it.
			return nil
		}
		if err != nil {
			return fmt.Errorf("store reminder: %w", err)
		}
		if err := scope.Queries.SettleSavedMessageReminder(ctx, dbgen.SettleSavedMessageReminderParams(args.key())); err != nil {
			return fmt.Errorf("settle reminder: %w", err)
		}
		savedChanged(scope.Outbox, args.SpaceID, args.MemberID)
		scope.Emit(events.ToMember(args.SpaceID, args.MemberID), openapi.NotificationEvent{
			Type: openapi.NotificationCreated, SpaceId: args.SpaceID, ConversationId: message.ConversationID,
			MessageId: message.ID, Kind: openapi.NotificationKindReminder, CreatedAt: &createdAt,
		})
		if mail {
			digest := DigestArgs{SpaceID: args.SpaceID, MemberID: args.MemberID}
			if _, err := s.jobs.InsertTx(ctx, scope.Tx, digest, &river.InsertOpts{ScheduledAt: s.now().Add(DigestDelay)}); err != nil {
				return fmt.Errorf("queue e-mail about reminder: %w", err)
			}
		}
		if w.notify.push && member.push && member.status == openapi.Offline {
			return push.Wake(ctx, s.jobs, scope.Tx, []uuid.UUID{member.accountID})
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return nil
	}
	return err
}
