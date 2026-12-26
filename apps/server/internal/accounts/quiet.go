package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/quiet"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
	"github.com/u-nik/nacho-chat/apps/server/internal/wallclock"
)

// The time zone of an account and its quiet times (docs/specification.md 3.1, 3.14): the pause of its notifications
// and its working hours. When an account is quiet, internal/quiet says; here is only what the person changes.

// maxPause is how far ahead a pause ends at most.
const maxPause = quiet.MaxPauseDays * 24 * time.Hour

// checkQuiet checks what a request says about the time zone and the quiet times, as far as that needs nothing of the
// account.
func checkQuiet(fields *validate.Fields, body openapi.AccountUpdate, now time.Time) {
	if body.TimeZone != nil {
		if _, ok := wallclock.Zone(*body.TimeZone); !ok {
			fields.Add("timeZone", apierror.FieldInvalid)
		}
	}
	if hours := body.WorkingHours; hours != nil {
		if hours.Weekdays != nil {
			days := *hours.Weekdays
			switch {
			case len(days) == 0:
				fields.Add("workingHours.weekdays", apierror.FieldRequired)
			case len(days) > len(wallclock.Weekdays):
				fields.Add("workingHours.weekdays", apierror.FieldTooLong)
			default:
				for i, day := range days {
					if !day.Valid() {
						fields.Add("workingHours.weekdays["+strconv.Itoa(i)+"]", apierror.FieldInvalid)
					}
				}
			}
		}
		if hours.From != nil && !wallclock.Reads(*hours.From) {
			fields.Add("workingHours.from", apierror.FieldInvalid)
		}
		if hours.To != nil && !wallclock.Reads(*hours.To) {
			fields.Add("workingHours.to", apierror.FieldInvalid)
		}
	}
	if body.PauseFor != nil && !body.PauseFor.Valid() {
		fields.Add("pauseFor", apierror.FieldInvalid)
	}
	if !body.PausedUntil.Given() {
		return
	}
	until, err := body.PausedUntil.Moment()
	switch {
	case body.PauseFor != nil:
		// Two ends of one pause.
		fields.Add("pausedUntil", apierror.FieldNotAllowed)
	case err != nil, until != nil && (!until.After(now) || until.After(now.Add(maxPause))):
		fields.Add("pausedUntil", apierror.FieldInvalid)
	}
}

// quietSettings are the time zone of an account and what it has set about its quiet times.
type quietSettings struct {
	timeZone string
	chosen   bool
	rules    quiet.Rules
}

// quietAfter returns what applies to an account after a request that checkQuiet has let through.
func quietAfter(current dbgen.GetAccountRow, body openapi.AccountUpdate, now time.Time) (quietSettings, error) {
	after := quietSettings{timeZone: current.TimeZone, chosen: current.TimeZoneChosen, rules: current.Quiet}
	if body.TimeZone != nil {
		chosen := body.TimeZoneChosen == nil || *body.TimeZoneChosen
		// A zone the browser named never takes the place of one the person has chosen.
		if chosen || !current.TimeZoneChosen {
			after.timeZone, after.chosen = *body.TimeZone, chosen
		}
	}
	if given := body.WorkingHours; given != nil {
		hours := after.rules.Working()
		if given.Enabled != nil {
			hours.Enabled = *given.Enabled
		}
		if given.Weekdays != nil {
			hours.Weekdays = nil
			for _, day := range wallclock.Weekdays {
				if slices.Contains(*given.Weekdays, day) {
					hours.Weekdays = append(hours.Weekdays, day)
				}
			}
		}
		if given.From != nil {
			hours.From = *given.From
		}
		if given.To != nil {
			hours.To = *given.To
		}
		if hours.Enabled && after.timeZone == "" {
			// Working hours without a clock would pause nothing.
			return quietSettings{}, apierror.InvalidFields([]apierror.FieldError{{Field: "timeZone", Code: apierror.FieldRequired}})
		}
		after.rules.Hours = hours
	}
	if body.PausedUntil.Given() {
		until, err := body.PausedUntil.Moment()
		if err != nil {
			return quietSettings{}, fmt.Errorf("read the end of the pause: %w", err)
		}
		if until == nil {
			after.rules = after.rules.Resume(now)
		} else {
			after.rules = after.rules.PauseUntil(*until)
		}
	}
	if body.PauseFor != nil {
		until, ok := quiet.PauseEnd(*body.PauseFor, now, after.timeZone)
		if !ok {
			return quietSettings{}, fmt.Errorf("no end for the pause %q", *body.PauseFor)
		}
		after.rules = after.rules.PauseUntil(until)
	}
	if body.NotifyAnyway != nil {
		after.rules.AnywayUntil = nil
		if *body.NotifyAnyway {
			after.rules = after.rules.NotifyAnyway(now, after.timeZone)
		}
	}
	after.rules = after.rules.Change(now, after.timeZone, current.Quiet, current.TimeZone)
	return after, nil
}

// changes puts what differs from the account as it was read into the update and reports whether anything does.
func (q quietSettings) changes(current dbgen.GetAccountRow, update *dbgen.UpdateAccountProfileParams) (bool, error) {
	changed := false
	if q.timeZone != current.TimeZone || q.chosen != current.TimeZoneChosen {
		update.TimeZone, update.TimeZoneChosen, changed = &q.timeZone, &q.chosen, true
	}
	if !q.rules.Equal(current.Quiet) {
		encoded, err := json.Marshal(q.rules)
		if err != nil {
			return false, fmt.Errorf("write quiet times: %w", err)
		}
		update.Quiet, changed = encoded, true
	}
	return changed, nil
}

// announceQuiet tells the open tabs and devices of the account that its quiet times have changed. If the account is
// quiet for less time than before, or not any more, what waits for the end of that time is due earlier, and two jobs per
// space look for it: one for the reminders of saved messages, at once or right after the new end (chat.AfterQuiet), and
// one for the e-mails, once the person has had the usual time to read (chat.DigestDelay).
func announceQuiet(ctx context.Context, work *tenant.Account, jobs Jobs, accountID uuid.UUID, before, after quietSettings, now time.Time) error {
	work.Outbox.Emit(events.ToAccount(accountID), openapi.QuietChangedEvent{Type: openapi.QuietChanged})
	was, is := before.rules.At(now, before.timeZone), after.rules.At(now, after.timeZone)
	if jobs == nil || !was.Quiet() || (is.Quiet() && !is.Until.Before(*was.Until)) {
		return nil
	}
	// Without a time of its own, a job wakes a worker right away; with one, it waits for the next look at the queue.
	var reminded *river.InsertOpts
	mailed := now.Add(chat.DigestDelay)
	if is.Quiet() {
		reminded = &river.InsertOpts{ScheduledAt: is.Until.Add(chat.AfterQuiet)}
		if is.Until.After(mailed) {
			mailed = *is.Until
		}
	}
	memberships, err := work.Queries.ListOwnMemberships(ctx, maxAnnouncedSpaces)
	if err != nil {
		return fmt.Errorf("list memberships of account: %w", err)
	}
	if len(memberships) == 0 {
		return nil
	}
	// In the order of the members, like the jobs the notifications of a message queue: inserting a unique job locks the
	// one that stands for it already.
	slices.SortFunc(memberships, func(a, b dbgen.ListOwnMembershipsRow) int { return bytes.Compare(a.ID[:], b.ID[:]) })
	waiting := make([]river.InsertManyParams, 0, 2*len(memberships))
	for _, membership := range memberships {
		waiting = append(waiting, river.InsertManyParams{
			Args:       chat.SavedReminderArgs{SpaceID: membership.SpaceID, MemberID: membership.ID},
			InsertOpts: reminded,
		}, river.InsertManyParams{
			Args:       chat.DigestArgs{SpaceID: membership.SpaceID, MemberID: membership.ID},
			InsertOpts: &river.InsertOpts{ScheduledAt: mailed},
		})
	}
	if _, err := jobs.InsertManyTx(ctx, work.Tx, waiting); err != nil {
		return fmt.Errorf("queue what waited for the end of a quiet time: %w", err)
	}
	return nil
}

// StatusPause is what the status of a member changed about the pause of the notifications (PauseWithStatus).
type StatusPause struct {
	accountID     uuid.UUID
	before, after quietSettings
	now           time.Time
}

// PauseWithStatus pauses the notifications of the acting account until the end of the status of its member, at most as
// long as a pause may last, or ends the pause that status began if until is nil (docs/specification.md 3.13). Another
// pause runs on. It locks the account and so comes before every other lock of the transaction; what follows from the
// change is told and queued by Announce, after them.
func PauseWithStatus(ctx context.Context, scope *tenant.Scope, accountID uuid.UUID, until *time.Time, now time.Time) (StatusPause, error) {
	account, err := scope.Queries.LockAccountQuiet(ctx, accountID)
	if errors.Is(err, pgx.ErrNoRows) {
		// The session outlived its account.
		return StatusPause{}, apierror.Unauthenticated()
	}
	if err != nil {
		return StatusPause{}, fmt.Errorf("lock account: %w", err)
	}
	if longest := now.Add(maxPause); until != nil && until.After(longest) {
		until = &longest
	}
	before := quietSettings{timeZone: account.TimeZone, rules: account.Quiet}
	after := before
	after.rules = before.rules.PauseWith(scope.Member.ID, until, now).Change(now, after.timeZone, before.rules, before.timeZone)
	change := StatusPause{accountID: accountID, before: before, after: after, now: now}
	if !change.changed() {
		return change, nil
	}
	encoded, err := json.Marshal(after.rules)
	if err != nil {
		return StatusPause{}, fmt.Errorf("write quiet times: %w", err)
	}
	if err := scope.Queries.SetAccountQuiet(ctx, dbgen.SetAccountQuietParams{ID: accountID, Quiet: encoded}); err != nil {
		return StatusPause{}, fmt.Errorf("update quiet times: %w", err)
	}
	return change, nil
}

func (p StatusPause) changed() bool {
	return !p.after.rules.Equal(p.before.rules)
}

// Announce tells the devices of the account that its quiet times have changed, if they have, and queues what waited for
// their end (announceQuiet).
func (p StatusPause) Announce(ctx context.Context, scope *tenant.Scope, jobs Jobs) error {
	if !p.changed() {
		return nil
	}
	work := &tenant.Account{Tx: scope.Tx, Queries: scope.Queries, Outbox: scope.Outbox}
	return announceQuiet(ctx, work, jobs, p.accountID, p.before, p.after, p.now)
}
