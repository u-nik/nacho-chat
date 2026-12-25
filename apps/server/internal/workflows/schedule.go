package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/queue"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Workflows that start at a time somebody chose (docs/specification.md 3.25, 5.9): once, every day, on certain
// weekdays or once a month, at a wall-clock time in the time zone of the workflow. A published workflow with such a
// trigger has one job, workflow_schedule, enqueued at its next time; the workflow names it, and a job that is not the
// one named does nothing, as for scheduled messages (3.19). Publishing enqueues it; unpublishing, removing, the system
// switching the workflow off and another schedule or time zone delete it, and a change enqueues the new one in the
// same transaction. When it runs, it starts one run per channel the workflow runs in, plans the next time and
// enqueues its job, all in one transaction.

const (
	repeatOnce    = string(openapi.Once)
	repeatDaily   = string(openapi.Daily)
	repeatWeekly  = string(openapi.Weekly)
	repeatMonthly = string(openapi.Monthly)

	// lastDayOfMonth is the day of a monthly schedule that stands for the last day of every month.
	lastDayOfMonth = -1

	// scheduleAttempts is how often the job tries when the database fails it. A job that gives up ends the schedule,
	// so it tries for as long as the queue's default, weeks with its growing pauses; a run it starts is never started
	// twice.
	scheduleAttempts = 25
	// scheduleTimeout bounds an attempt: one run per channel, at most MaxChannelsPerWorkflow.
	scheduleTimeout = time.Minute
	// scheduleSearchDays bounds the search for the next day of a schedule. A monthly one finds it within two months:
	// a day the month does not have runs on its last day.
	scheduleSearchDays = 400
	// lastPlannableYear is the last year in UTC a schedule can come due in: the queue keeps the time of a job as JSON,
	// which knows no later one. A "once" in its last hours in a zone west of UTC lies beyond it.
	lastPlannableYear = 9999
	// giveUpTimeout bounds the transaction that ends a schedule whose job gave up; giveUpRetry is when a job whose
	// schedule could not be ended comes again.
	giveUpTimeout = 10 * time.Second
	giveUpRetry   = 5 * time.Minute
)

// timeOfDay is how a schedule spells its time: HH:MM, 24 hours. dateOfOnce is the day of a schedule that runs once.
var (
	timeOfDay  = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	dateOfOnce = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
)

// weekdays are the days of a week in the order a schedule keeps them, Monday first; weekdayOf is what the standard
// library calls each.
var (
	weekdays  = []openapi.Weekday{openapi.Monday, openapi.Tuesday, openapi.Wednesday, openapi.Thursday, openapi.Friday, openapi.Saturday, openapi.Sunday}
	weekdayOf = map[openapi.Weekday]time.Weekday{
		openapi.Monday: time.Monday, openapi.Tuesday: time.Tuesday, openapi.Wednesday: time.Wednesday,
		openapi.Thursday: time.Thursday, openapi.Friday: time.Friday, openapi.Saturday: time.Saturday, openapi.Sunday: time.Sunday,
	}
)

// schedule is the trigger schedule as the engine reads it. A draft may leave out what its repetition takes.
type schedule struct {
	repeat string
	// clock is the time of day as HH:MM, empty in a draft that has none.
	clock string
	// date is the day of a schedule that runs once, as YYYY-MM-DD; empty in a draft that has none.
	date string
	// days are the weekdays of a weekly schedule, each once, Monday first.
	days []openapi.Weekday
	// dayOfMonth is the day of a monthly schedule, 1 to 31 or lastDayOfMonth; nil in a draft that has none.
	dayOfMonth *int
}

// api returns the schedule as the API carries it and the database stores it: each repetition with the field it
// takes, also where a draft has it empty.
func (s schedule) api() openapi.WorkflowTriggerSchedule {
	shown := openapi.WorkflowTriggerSchedule{
		Kind: openapi.Schedule, Repeat: openapi.WorkflowTriggerScheduleRepeat(s.repeat), Time: s.clock,
	}
	switch s.repeat {
	case repeatOnce:
		date := s.date
		shown.Date = &date
	case repeatWeekly:
		days := slices.Clone(s.days)
		if days == nil {
			days = []openapi.Weekday{}
		}
		shown.Weekdays = &days
	case repeatMonthly:
		if s.dayOfMonth != nil {
			day := *s.dayOfMonth
			shown.DayOfMonth = &day
		}
	}
	return shown
}

// readSchedule checks the trigger schedule of a request. A field that does not belong to the repetition is
// not_allowed, also when it is empty; a draft may leave out what the repetition takes, or leave it empty, and the time. With complete, the time and what
// the repetition takes are there.
func readSchedule(fields *validate.Fields, given openapi.WorkflowTriggerSchedule, complete bool) schedule {
	found := schedule{repeat: string(given.Repeat)}
	switch {
	case given.Repeat == "":
		fields.Add("trigger.repeat", apierror.FieldRequired)
		return found
	case !given.Repeat.Valid():
		fields.Add("trigger.repeat", apierror.FieldInvalid)
		return found
	}
	found.clock = strings.TrimSpace(given.Time)
	switch {
	case found.clock == "" && complete:
		fields.Add("trigger.time", apierror.FieldRequired)
	case found.clock != "" && !timeOfDay.MatchString(found.clock):
		fields.Add("trigger.time", apierror.FieldInvalid)
	}
	// Each repetition takes the one field that belongs to it: another one is refused if it is there at all, and its
	// own is required, with a value, only for publishing.
	takes := func(field string, own, there, filled bool) bool {
		switch {
		case !own && there:
			fields.Add("trigger."+field, apierror.FieldNotAllowed)
		case own && !filled && complete:
			fields.Add("trigger."+field, apierror.FieldRequired)
		}
		return own && filled
	}
	date := ""
	if given.Date != nil {
		date = strings.TrimSpace(*given.Date)
	}
	if takes("date", found.repeat == repeatOnce, given.Date != nil, date != "") {
		if _, err := time.Parse(time.DateOnly, date); err != nil || !dateOfOnce.MatchString(date) {
			fields.Add("trigger.date", apierror.FieldInvalid)
		}
		found.date = date
	}
	var days []openapi.Weekday
	if given.Weekdays != nil {
		days = *given.Weekdays
	}
	if takes("weekdays", found.repeat == repeatWeekly, given.Weekdays != nil, len(days) > 0) {
		if len(days) > len(weekdays) {
			fields.Add("trigger.weekdays", apierror.FieldTooLong)
		}
		for i, day := range days {
			if !day.Valid() {
				fields.Add("trigger.weekdays["+strconv.Itoa(i)+"]", apierror.FieldInvalid)
			}
		}
		for _, day := range weekdays {
			if slices.Contains(days, day) {
				found.days = append(found.days, day)
			}
		}
	}
	if takes("dayOfMonth", found.repeat == repeatMonthly, given.DayOfMonth != nil, given.DayOfMonth != nil) {
		day := *given.DayOfMonth
		if !dayOfAMonth(day) {
			fields.Add("trigger.dayOfMonth", apierror.FieldInvalid)
		}
		found.dayOfMonth = &day
	}
	return found
}

// dayOfAMonth reports whether a monthly schedule can name a day: 1 to 31, or lastDayOfMonth.
func dayOfAMonth(day int) bool {
	return day == lastDayOfMonth || (day >= 1 && day <= 31)
}

// storedSchedule reads the schedule of a stored workflow. ok is false for one next cannot plan by, a repetition, a time
// or a day only a later release writes: taken for a schedule without a time to come, it would end. What a draft leaves
// out stays out.
func storedSchedule(given openapi.WorkflowTriggerSchedule) (found schedule, ok bool) {
	found, ok = schedule{repeat: string(given.Repeat), clock: given.Time, dayOfMonth: given.DayOfMonth}, given.Repeat.Valid()
	if found.clock != "" {
		_, _, reads := clockOf(found.clock)
		ok = ok && reads
	}
	if given.Date != nil && *given.Date != "" {
		found.date = *given.Date
		_, err := time.Parse(time.DateOnly, found.date)
		ok = ok && err == nil
	}
	if given.Weekdays != nil {
		found.days = *given.Weekdays
		for _, day := range found.days {
			ok = ok && day.Valid()
		}
	}
	return found, ok && (found.dayOfMonth == nil || dayOfAMonth(*found.dayOfMonth))
}

// next returns the first time the schedule comes due after a moment, in the time zone of the workflow; ok is false
// when it has none: a schedule that ran once and whose time has passed, a draft that lacks what its repetition
// takes, and a time after lastPlannableYear. A time that the clocks skip on a day comes due at the first minute after the gap, one they pass twice the
// first time only, and day 29, 30 or 31 on the last day of a month without it.
func (s schedule) next(zone *time.Location, after time.Time) (time.Time, bool) {
	hour, minute, ok := clockOf(s.clock)
	if !ok {
		return time.Time{}, false
	}
	if s.repeat == repeatOnce {
		day, err := time.Parse(time.DateOnly, s.date)
		if err != nil {
			return time.Time{}, false
		}
		at := wallTime(day.Year(), day.Month(), day.Day(), hour, minute, zone)
		return at, at.After(after) && plannable(at)
	}
	// From the day before the moment's own: a time a day before may still lie ahead of it across a change of the
	// clocks. The days are counted at noon in UTC, which no change of the clocks moves.
	start := after.In(zone)
	for i := -1; i < scheduleSearchDays; i++ {
		day := time.Date(start.Year(), start.Month(), start.Day()+i, 12, 0, 0, 0, time.UTC)
		if !s.on(day) {
			continue
		}
		if at := wallTime(day.Year(), day.Month(), day.Day(), hour, minute, zone); at.After(after) {
			return at, plannable(at)
		}
	}
	return time.Time{}, false
}

// plannable reports whether the queue can keep a job for a time (lastPlannableYear).
func plannable(at time.Time) bool {
	return at.UTC().Year() <= lastPlannableYear
}

// on reports whether the schedule comes due on a day, as the calendar names it.
func (s schedule) on(day time.Time) bool {
	switch s.repeat {
	case repeatDaily:
		return true
	case repeatWeekly:
		return slices.ContainsFunc(s.days, func(one openapi.Weekday) bool { return weekdayOf[one] == day.Weekday() })
	case repeatMonthly:
		if s.dayOfMonth == nil {
			return false
		}
		last := time.Date(day.Year(), day.Month()+1, 0, 12, 0, 0, 0, time.UTC).Day()
		wanted := *s.dayOfMonth
		if wanted == lastDayOfMonth || wanted > last {
			wanted = last
		}
		return day.Day() == wanted
	}
	return false
}

// clockOf reads HH:MM.
func clockOf(clock string) (hour, minute int, ok bool) {
	if !timeOfDay.MatchString(clock) {
		return 0, 0, false
	}
	hour, _ = strconv.Atoi(clock[:2])
	minute, _ = strconv.Atoi(clock[3:])
	return hour, minute, true
}

// wallTime returns the first moment at which the clocks of a zone show a day and a time. If they skip it, because
// they go forward, it returns the first moment after the gap; if they show it twice, because they go back, the first
// of the two. time.Date promises neither: it picks one of the two offsets around a change of the clocks.
func wallTime(year int, month time.Month, day, hour, minute int, zone *time.Location) time.Time {
	// The day and the time as if the zone were UTC: subtracting an offset of the zone makes a moment of it.
	naive := time.Date(year, month, day, hour, minute, 0, 0, time.UTC)
	shows := func(at time.Time) bool {
		local := at.In(zone)
		return local.Year() == year && local.Month() == month && local.Day() == day && local.Hour() == hour && local.Minute() == minute
	}
	// The offsets in force two days before and two days after: one change of the clocks at most lies between.
	var offsets []int
	for _, probe := range []time.Time{naive.Add(-48 * time.Hour), naive.Add(48 * time.Hour)} {
		_, offset := probe.In(zone).Zone()
		offsets = append(offsets, offset)
	}
	var found time.Time
	for _, offset := range offsets {
		at := naive.Add(-time.Duration(offset) * time.Second)
		if shows(at) && (found.IsZero() || at.Before(found)) {
			found = at
		}
	}
	if !found.IsZero() {
		return found
	}
	// In the gap: with the offset before it, the moment lies after the change, whose start is the first moment the
	// clocks show again, the end of the gap.
	after := naive.Add(-time.Duration(offsets[0]) * time.Second).In(zone)
	start, _ := after.ZoneBounds()
	if start.IsZero() {
		return after
	}
	return start
}

// ScheduleArgs is the time a schedule of a workflow comes due. The job is enqueued for that time in the transaction
// that publishes the workflow, changes its schedule or runs the job before; the workflow names the job that is due,
// and any other does nothing.
type ScheduleArgs struct {
	SpaceID    uuid.UUID `json:"spaceId"`
	WorkflowID uuid.UUID `json:"workflowId"`
	// At is the time the job is planned for: the runs carry it as trigger.time, and the next time is planned from
	// it, or from the moment the job runs if that is later.
	At time.Time `json:"at"`
}

func (ScheduleArgs) Kind() string { return "workflow_schedule" }

func (ScheduleArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueRuns, MaxAttempts: scheduleAttempts}
}

// ScheduleWorker starts the runs of a workflow whose schedule came due.
type ScheduleWorker struct {
	river.WorkerDefaults[ScheduleArgs]
	service *Service
}

func NewScheduleWorker(service *Service) *ScheduleWorker {
	return &ScheduleWorker{service: service}
}

func (w *ScheduleWorker) Timeout(*river.Job[ScheduleArgs]) time.Duration {
	return scheduleTimeout
}

func (w *ScheduleWorker) Work(ctx context.Context, job *river.Job[ScheduleArgs]) error {
	capped, err := w.service.fireSchedule(ctx, job.Args, job.ID)
	if errors.Is(err, errUnknownDefinition) {
		// A later release wrote the schedule during a rollout. A snooze counts no attempt: the job waits for a pod
		// of that release.
		w.service.leave(ctx, metBySchedule, job.Args.SpaceID, unknownWorkflow{id: job.Args.WorkflowID, err: err})
		return river.JobSnooze(unknownDefinitionRetry)
	}
	if err != nil {
		if queue.LastAttempt(ctx, job.JobRow) && w.service.giveUpSchedule(ctx, job.Args, job.ID, err) != nil {
			// Ending the schedule failed as well: the queue would discard the job while the workflow still shows its
			// time. A snooze counts no attempt: the job comes again at its last attempt and tries both once more.
			return river.JobSnooze(giveUpRetry)
		}
		return err
	}
	if capped > 0 {
		w.service.ended.WithLabelValues(triggerSchedule, runCapped).Add(float64(capped))
	}
	return nil
}

// giveUpSchedule ends the schedule of a workflow whose job failed its last attempt and is given up, if the workflow
// still names that job: it no longer shows a next time that nothing will start, and its editor says that the schedule
// stopped. Publishing it again plans it anew. It locks only the workflow, as taking a job back does. It returns what
// kept it from ending the schedule, nil also for a space or a workflow that is gone.
func (s *Service) giveUpSchedule(ctx context.Context, args ScheduleArgs, jobID int64, cause error) error {
	slog.ErrorContext(ctx, "schedule of workflow gave up after its last attempt; it stops until the workflow is published again",
		"spaceId", args.SpaceID, "workflowId", args.WorkflowID, "error", cause)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), giveUpTimeout)
	defer cancel()
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		row, err := scope.Queries.LockWorkflowOfRun(ctx, dbgen.LockWorkflowOfRunParams{SpaceID: scope.Space.ID, ID: args.WorkflowID})
		if isNoRows(err) || (err == nil && !names(row, jobID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock workflow of schedule: %w", err)
		}
		return scope.Queries.SetWorkflowSchedule(ctx, dbgen.SetWorkflowScheduleParams{SpaceID: scope.Space.ID, ID: row.ID})
	})
	if err != nil && !errors.Is(err, tenant.ErrSpaceGone) {
		slog.ErrorContext(ctx, "could not end the schedule of a workflow whose job gave up; the job comes again",
			"spaceId", args.SpaceID, "workflowId", args.WorkflowID, "error", err)
		return err
	}
	return nil
}

// names reports whether a workflow names this job as the one due for its schedule.
func names(row dbgen.Workflow, jobID int64) bool {
	return row.ScheduleJobID != nil && *row.ScheduleJobID == jobID
}

// fireSchedule starts the runs of a workflow whose schedule came due and plans the next time, all in one
// transaction, and returns how many runs the caps kept from starting. Like a start by hand, it lines up behind the
// starts of the space (LockWorkflowRunQuota); then it holds the space shared (HoldSpace), so that deleting or
// restoring it waits for the job and the job for them, the channels the workflow is switched on in with for key share,
// in the order of their ID, and then locks the workflow, whose job it replaces. A channel switched on after the time
// came due takes part from the next time on. In a space deleted as it is held, and for a workflow that calls a system
// outside while outbound integrations are off (switchedOff), it starts nothing but plans the next time all the same:
// a space that is restored, or integrations switched on again, run the schedule on.
func (s *Service) fireSchedule(ctx context.Context, args ScheduleArgs, jobID int64) (int, error) {
	capped := 0
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		capped = 0
		spaceID := scope.Space.ID
		// Without a lock first: a job that is no longer named, after a change of the schedule, does nothing.
		unlocked, err := scope.Queries.ReadWorkflow(ctx, dbgen.ReadWorkflowParams{SpaceID: spaceID, ID: args.WorkflowID})
		if isNoRows(err) || (err == nil && !names(unlocked, jobID)) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read workflow of schedule: %w", err)
		}
		if err := scope.Queries.LockWorkflowRunQuota(ctx, spaceID.String()); err != nil {
			return fmt.Errorf("line up for starting runs: %w", err)
		}
		// Whether the space is deleted as it is now, not as the transaction found it before it waited its turn.
		space, err := scope.Queries.HoldSpace(ctx, spaceID)
		if isNoRows(err) {
			return tenant.ErrSpaceGone
		}
		if err != nil {
			return fmt.Errorf("hold space of schedule: %w", err)
		}
		held, err := scope.Queries.HoldScheduleConversations(ctx, dbgen.HoldScheduleConversationsParams{SpaceID: spaceID, WorkflowID: args.WorkflowID})
		if err != nil {
			return fmt.Errorf("hold channels of workflow: %w", err)
		}
		row, err := scope.Queries.LockWorkflowOfRun(ctx, dbgen.LockWorkflowOfRunParams{SpaceID: spaceID, ID: args.WorkflowID})
		if isNoRows(err) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("lock workflow of schedule: %w", err)
		}
		// Again under the lock: a change that committed meanwhile named another job, or none.
		if !names(row, jobID) {
			return nil
		}
		current, err := scope.Queries.GetWorkflow(ctx, dbgen.GetWorkflowParams{SpaceID: spaceID, ID: row.ID})
		gone := isNoRows(err)
		if err != nil && !gone {
			return fmt.Errorf("load workflow of schedule: %w", err)
		}
		// A workflow that is not published is not read: a draft may name what is not there, and it starts nothing.
		ended, made := gone || row.State != statePublished, definition{}
		if !ended {
			if made, err = readStored(row.Trigger, row.Steps); err != nil {
				return err
			}
			ended = made.trigger.kind != triggerSchedule
		}
		// Whatever ended the schedule without taking its job back, as a pod of the previous release does, ends it
		// here: the workflow names no job and shows no next time any more.
		if ended {
			if err := scope.Queries.SetWorkflowSchedule(ctx, dbgen.SetWorkflowScheduleParams{SpaceID: spaceID, ID: row.ID}); err != nil {
				return fmt.Errorf("end schedule of workflow: %w", err)
			}
			return nil
		}
		zone, err := time.LoadLocation(row.TimeZone)
		if err != nil {
			return fmt.Errorf("load time zone of workflow: %w", err)
		}
		due := args.At.UTC()
		// The steps as read, nested ones too, as the other starts check them (Service.starts).
		calls := !s.requests.enabled && len(webRequests(made.steps)) > 0
		if current.BotActive && space.DeletedAt == nil && !calls && len(made.steps) > 0 {
			if capped, err = s.startScheduled(ctx, scope, row, made.steps[0].id, held, due); err != nil {
				return err
			}
		}
		// Planned from the time it was due, or from now if the job runs late: times that passed meanwhile are not
		// made up for. A workflow whose bot is gone runs nowhere again (3.25), and plans nothing.
		from := s.now()
		if from.Before(due) {
			from = due
		}
		next, ok := made.trigger.schedule.next(zone, from)
		done := dbgen.NoteWorkflowScheduleDueParams{SpaceID: spaceID, ID: row.ID, DueAt: &due}
		if ok && current.BotActive {
			jobID, err := s.queueSchedule(ctx, scope, row.ID, next)
			if err != nil {
				return err
			}
			done.ScheduleJobID, done.NextRunAt = &jobID, &next
		}
		if err := scope.Queries.NoteWorkflowScheduleDue(ctx, done); err != nil {
			return fmt.Errorf("note schedule of workflow: %w", err)
		}
		return nil
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return 0, nil
	}
	return capped, err
}

// startScheduled starts one run in every channel among those held that the workflow was switched on in at the time it
// was due and runs in now, keyed by the activation and that time, so that a repetition of the job starts nothing
// twice, and returns how many runs the caps kept from starting. Each run begins at the step first. The caller holds LockWorkflowRunQuota, the channels and the
// workflow.
func (s *Service) startScheduled(ctx context.Context, scope *tenant.Scope, row dbgen.Workflow, first uuid.UUID, held []uuid.UUID, due time.Time) (int, error) {
	if len(held) == 0 {
		return 0, nil
	}
	spaceID := scope.Space.ID
	activations, err := scope.Queries.ListScheduleActivations(ctx, dbgen.ListScheduleActivationsParams{
		SpaceID: spaceID, WorkflowID: row.ID, ConversationIds: held, DueAt: due,
	})
	if err != nil {
		return 0, fmt.Errorf("list channels of workflow: %w", err)
	}
	moment := due.Format(time.RFC3339Nano)
	var wanted []start
	channelOf := map[uuid.UUID]uuid.UUID{}
	for _, one := range activations {
		if !one.Runs {
			continue
		}
		key := uuid.NewSHA1(one.ID, []byte(triggerSchedule+"/"+moment))
		wanted = append(wanted, start{key: key})
		channelOf[key] = one.ConversationID
	}
	if len(wanted) == 0 {
		return 0, nil
	}
	if wanted, err = s.notStarted(ctx, scope, row.ID, wanted); err != nil || len(wanted) == 0 {
		return 0, err
	}
	counts, err := scope.Queries.CountUnfinishedWorkflowRuns(ctx, dbgen.CountUnfinishedWorkflowRunsParams{SpaceID: spaceID, WorkflowID: row.ID})
	if err != nil {
		return 0, fmt.Errorf("count unfinished runs: %w", err)
	}
	capped := 0
	room := max(min(MaxUnfinishedRunsPerWorkflow-int(counts.OfWorkflow), MaxUnfinishedRunsPerSpace-int(counts.OfSpace)), 0)
	if len(wanted) > room {
		capped = len(wanted) - room
		if err := countCapped(ctx, scope, row.ID, capped); err != nil {
			return 0, err
		}
		wanted = wanted[:room]
	}
	pending := make([]pendingRun, 0, len(wanted))
	for _, unit := range wanted {
		conversationID := channelOf[unit.key]
		runID, err := uuid.NewV7()
		if err != nil {
			return 0, err
		}
		variables, err := json.Marshal(map[string]value{
			variableChannel:      {Type: typeChannel, Value: conversationID.String()},
			variableTime:         {Type: typeTime, Value: moment},
			variableWorkflowName: {Type: typeText, Value: row.Name},
		})
		if err != nil {
			return 0, err
		}
		key := unit.key
		pending = append(pending, pendingRun{
			params: dbgen.CreateTriggeredWorkflowRunParams{
				SpaceID: spaceID, ID: runID, WorkflowID: row.ID, WorkflowVersion: row.Version, ConversationID: conversationID,
				Trigger: row.Trigger, Steps: row.Steps, TriggerKey: &key, Position: &first, Variables: variables,
			},
			args: RunArgs{SpaceID: spaceID, RunID: runID},
		})
	}
	return capped, s.store(ctx, scope, pending)
}

// queueSchedule enqueues the job of a schedule's next time and returns its number for the workflow.
func (s *Service) queueSchedule(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID, at time.Time) (int64, error) {
	queued, err := s.jobs.InsertTx(ctx, scope.Tx, ScheduleArgs{SpaceID: scope.Space.ID, WorkflowID: workflowID, At: at}, &river.InsertOpts{ScheduledAt: at})
	if err != nil {
		return 0, fmt.Errorf("queue schedule of workflow: %w", err)
	}
	return queued.Job.ID, nil
}

// plan replaces the job of a locked workflow's schedule with one at its next time from now, for publishing it and for
// another schedule or time zone of a published one: a workflow of another trigger gets none. A schedule with no time
// to come, one that runs once at a time that has passed, is refused at its date.
func (s *Service) plan(ctx context.Context, scope *tenant.Scope, row dbgen.Workflow, made trigger, timeZone string) error {
	if err := s.unplan(ctx, scope, row); err != nil {
		return err
	}
	if made.kind != triggerSchedule {
		return nil
	}
	zone, err := time.LoadLocation(timeZone)
	if err != nil {
		return fmt.Errorf("load time zone of workflow: %w", err)
	}
	next, ok := made.schedule.next(zone, s.now())
	if !ok {
		return invalidField("trigger.date", apierror.FieldInvalid)
	}
	jobID, err := s.queueSchedule(ctx, scope, row.ID, next)
	if err != nil {
		return err
	}
	err = scope.Queries.SetWorkflowSchedule(ctx, dbgen.SetWorkflowScheduleParams{SpaceID: row.SpaceID, ID: row.ID, ScheduleJobID: &jobID, NextRunAt: &next})
	if err != nil {
		return fmt.Errorf("plan schedule of workflow: %w", err)
	}
	return nil
}

// unplan deletes the job of a locked workflow's schedule, for unpublishing, removing and switching it off, and
// before another one is planned. A job that runs right now stays: it waits for the workflow and then finds that it is
// no longer the one named.
func (s *Service) unplan(ctx context.Context, scope *tenant.Scope, row dbgen.Workflow) error {
	if row.ScheduleJobID == nil && row.NextRunAt == nil {
		return nil
	}
	if err := s.dropJob(ctx, scope, row.ScheduleJobID); err != nil {
		return err
	}
	if err := scope.Queries.SetWorkflowSchedule(ctx, dbgen.SetWorkflowScheduleParams{SpaceID: row.SpaceID, ID: row.ID}); err != nil {
		return fmt.Errorf("end schedule of workflow: %w", err)
	}
	return nil
}
