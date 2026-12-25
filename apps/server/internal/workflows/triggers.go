package workflows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Workflows that start by themselves (docs/specification.md 3.25, 5.9): on a message with a keyword, a reaction with
// an emoji, a person joining a channel they are switched on in. internal/chat notes what happened next to the events
// of a change (tenant.Outbox.Occur), the same note the event subscriptions of bots hear (3.26). Right before the change
// commits, Enqueue asks which workflows listen in the conversation and compares their keywords and emoji with what
// happened, then and there: an edit that adds a keyword before the job runs starts nothing. The text of a message it
// reads there itself; the note carries none. For the workflows that match it queues one job, conversation_event, in
// the change's transaction. The job checks what may have changed since (the message deleted, the reaction taken back,
// whoever joined gone again, the workflow unpublished) and a bot as the author, and starts the runs, each with a key
// that keeps a repeated job from starting a run twice.

const (
	// QueueTriggers is the queue of conversation_event: a backlog of what happened in busy channels holds up no run
	// that is under way, and a worker of a release before it, which does not work the queue, takes none of its jobs.
	QueueTriggers = "triggers"

	// eventAttempts is how often the job tries when the database fails it; a run it starts is never started twice.
	eventAttempts = 10
	// eventTimeout bounds an attempt: a user group that brings hundreds of people into a channel starts a run for
	// each of them, in one transaction.
	eventTimeout = 2 * time.Minute

	// runCapped is the result the metric counts for a run that a cap kept from starting.
	runCapped = "capped"
)

// triggerOn says which trigger what happened in a conversation can start, none for what starts nothing: an edit, a
// deletion, a reaction taken back, somebody leaving.
func triggerOn(kind tenant.OccurrenceKind) string {
	switch kind {
	case tenant.MessageCreated:
		return triggerMessagePosted
	case tenant.ReactionAdded:
		return triggerReactionAdded
	case tenant.MemberJoined, tenant.EveryoneJoined:
		return triggerMemberJoined
	}
	return ""
}

// EventArgs is what happened in a conversation, for the workflows that start on it. It names what happened, never a
// text: the job reads the message when it runs.
type EventArgs struct {
	SpaceID        uuid.UUID `json:"spaceId"`
	ConversationID uuid.UUID `json:"conversationId"`
	// Trigger is the kind of trigger it can start: message_posted, reaction_added or member_joined.
	Trigger string `json:"trigger"`
	// MessageID is the message that was sent, or reacted to.
	MessageID *uuid.UUID `json:"messageId,omitempty"`
	// MemberID is who reacted, Emoji the reaction as the message carries it.
	MemberID *uuid.UUID `json:"memberId,omitempty"`
	Emoji    string     `json:"emoji,omitempty"`
	// JoinedAt is the moment people joined the channel: everybody one change lets in joins at the same moment, and
	// one job starts the runs for all of them.
	JoinedAt *time.Time `json:"joinedAt,omitempty"`
	// WorkflowIDs are the workflows that listened and matched when it happened, in the order of their ID.
	WorkflowIDs []uuid.UUID `json:"workflowIds"`
}

func (EventArgs) Kind() string { return "conversation_event" }

func (EventArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueTriggers, MaxAttempts: eventAttempts}
}

// Enqueue queues the job that starts workflows for what a transaction let happen, in that transaction
// (tenant.Subscribers): one per message sent and per reaction added, and one per channel that people joined, where a
// published workflow switched on there matches it. Which workflows listen, it asks in one read by an index; a channel
// without workflows costs no more, and a message without a keyword queues nothing.
func (s *Service) Enqueue(ctx context.Context, tx pgx.Tx, occurred []tenant.Occurrence) error {
	var conversations []uuid.UUID
	var kinds []string
	for _, o := range occurred {
		kind := triggerOn(o.Kind)
		if kind == "" {
			continue
		}
		if o.SpaceID != occurred[0].SpaceID {
			return fmt.Errorf("occurrences of two spaces in one transaction: %s and %s", occurred[0].SpaceID, o.SpaceID)
		}
		if !slices.Contains(conversations, o.ConversationID) {
			conversations = append(conversations, o.ConversationID)
		}
		if !slices.Contains(kinds, kind) {
			kinds = append(kinds, kind)
		}
	}
	if len(conversations) == 0 {
		return nil
	}
	spaceID := occurred[0].SpaceID
	queries := dbgen.New(tx)
	rows, err := queries.ListListeningWorkflows(ctx, dbgen.ListListeningWorkflowsParams{
		SpaceID: spaceID, ConversationIds: conversations, Kinds: kinds,
	})
	if err != nil {
		return fmt.Errorf("find workflows that start on a change: %w", err)
	}
	if len(rows) == 0 {
		return nil
	}
	// Each trigger read once, by the conversation and the kind it listens to, in the order of the workflows: one
	// change can let somebody into every default channel of the space.
	type place struct {
		conversationID uuid.UUID
		kind           string
	}
	type listener struct {
		id      uuid.UUID
		trigger trigger
		at      time.Time
	}
	listening := map[place][]listener{}
	for _, row := range rows {
		t, err := readStoredTrigger(row.Trigger)
		if err != nil {
			// A trigger a later release wrote is left to its pods; this one does not know what it matches. The
			// transaction is the caller's: one that runs again counts it again.
			s.leave(ctx, metByEvent, spaceID, unknownWorkflow{id: row.WorkflowID, err: err})
			continue
		}
		at := place{row.ConversationID, t.kind}
		listening[at] = append(listening[at], listener{id: row.WorkflowID, trigger: t, at: row.At})
	}
	var jobs []river.InsertManyParams
	joined := map[uuid.UUID]bool{}
	for _, o := range occurred {
		kind := triggerOn(o.Kind)
		if kind == "" || (kind == triggerMemberJoined && joined[o.ConversationID]) {
			continue
		}
		listeners := listening[place{o.ConversationID, kind}]
		if len(listeners) == 0 {
			continue
		}
		what := event{emoji: o.Emoji, joined: kind == triggerMemberJoined}
		if kind == triggerMessagePosted {
			// The message as it is sent, read here and not carried by the note: what a person wrote, or nothing.
			message, err := queries.GetTriggerMessage(ctx, dbgen.GetTriggerMessageParams{
				SpaceID: spaceID, ConversationID: o.ConversationID, ID: o.MessageID,
			})
			if isNoRows(err) || (err == nil && !message.ByPerson) {
				continue
			}
			if err != nil {
				return fmt.Errorf("read sent message: %w", err)
			}
			// A reply that was also sent to the channel is a message of the channel.
			what.text, what.reply = message.Body, message.ThreadRootID != nil && message.ConversationSeq == nil
		}
		args := EventArgs{SpaceID: spaceID, ConversationID: o.ConversationID, Trigger: kind}
		for _, one := range listeners {
			if matches(one.trigger, what) {
				args.WorkflowIDs = append(args.WorkflowIDs, one.id)
				args.JoinedAt = &one.at
			}
		}
		if len(args.WorkflowIDs) == 0 {
			continue
		}
		switch kind {
		case triggerMemberJoined:
			// One job for everybody the change let into the channel.
			joined[o.ConversationID] = true
		case triggerMessagePosted:
			args.MessageID, args.JoinedAt = &o.MessageID, nil
		case triggerReactionAdded:
			args.MessageID, args.MemberID, args.Emoji, args.JoinedAt = &o.MessageID, &o.MemberID, o.Emoji, nil
		}
		jobs = append(jobs, river.InsertManyParams{Args: args})
	}
	if len(jobs) == 0 {
		return nil
	}
	if _, err := s.jobs.InsertManyTx(ctx, tx, jobs); err != nil {
		return fmt.Errorf("queue start of workflows: %w", err)
	}
	return nil
}

// EventWorker starts the workflows that what happened in a conversation matches.
type EventWorker struct {
	river.WorkerDefaults[EventArgs]
	service *Service
}

func NewEventWorker(service *Service) *EventWorker {
	return &EventWorker{service: service}
}

func (w *EventWorker) Timeout(*river.Job[EventArgs]) time.Duration {
	return eventTimeout
}

func (w *EventWorker) Work(ctx context.Context, job *river.Job[EventArgs]) error {
	capped, err := w.service.startTriggered(ctx, job.Args, func(ctx context.Context, tx pgx.Tx) error {
		// What the job came to and that it is done commit together: a job worked again after its commit, when its
		// pod died before the queue noted it, counts no run kept from starting twice.
		_, err := river.JobCompleteTx[*riverpgxv5.Driver](ctx, tx, job)
		return err
	})
	if err != nil {
		return err
	}
	// The metric and the history of the workflow say how often; a line per change would fill the log of a busy
	// channel while the cap holds.
	if capped > 0 {
		w.service.ended.WithLabelValues(job.Args.Trigger, runCapped).Add(float64(capped))
	}
	return nil
}

// happening is what happened, as the job reads it: the message of a trigger that has one, who reacted and with
// what, or who joined.
type happening struct {
	message *dbgen.GetTriggerMessageRow
	// reactor reacted with emoji, the spelling the message carries.
	reactor uuid.UUID
	emoji   string
	// people are who joined at joinedAt and are still in the channel.
	people   []uuid.UUID
	joinedAt time.Time
}

// readHappening reads what happened as it stands now: nil if it starts nothing any more or never did, because the message
// is deleted, the reaction taken back, whoever joined has left, or a bot wrote, reacted or joined.
func readHappening(ctx context.Context, scope *tenant.Scope, args EventArgs) (*happening, error) {
	spaceID := scope.Space.ID
	found := &happening{}
	if args.Trigger == triggerMemberJoined {
		if args.JoinedAt == nil {
			return nil, nil
		}
		people, err := scope.Queries.ListJoinedPeople(ctx, dbgen.ListJoinedPeopleParams{
			SpaceID: spaceID, ConversationID: args.ConversationID, JoinedAt: *args.JoinedAt,
		})
		if err != nil {
			return nil, fmt.Errorf("list who joined: %w", err)
		}
		if len(people) == 0 {
			return nil, nil
		}
		found.people, found.joinedAt = people, *args.JoinedAt
		return found, nil
	}
	if args.MessageID == nil {
		return nil, nil
	}
	message, err := scope.Queries.GetTriggerMessage(ctx, dbgen.GetTriggerMessageParams{
		SpaceID: spaceID, ConversationID: args.ConversationID, ID: *args.MessageID,
	})
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read message of trigger: %w", err)
	}
	found.message = &message
	switch args.Trigger {
	case triggerMessagePosted:
		if !message.ByPerson {
			return nil, nil
		}
	case triggerReactionAdded:
		if args.MemberID == nil {
			return nil, nil
		}
		reaction, err := scope.Queries.GetTriggerReaction(ctx, dbgen.GetTriggerReactionParams{
			SpaceID: spaceID, MessageID: message.ID, MemberID: *args.MemberID, EmojiKey: validate.EmojiKey(args.Emoji),
		})
		if isNoRows(err) || (err == nil && !reaction.ByPerson) {
			return nil, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read reaction of trigger: %w", err)
		}
		// The spelling the message carries it under now: one given again under another spelling meanwhile.
		found.reactor, found.emoji = *args.MemberID, reaction.Emoji
	default:
		return nil, nil
	}
	return found, nil
}

// event is what happened, as the change that let it happen knows it: the text of a new message and whether it is a
// reply, the emoji of a reaction, or that somebody joined.
type event struct {
	text   string
	reply  bool
	emoji  string
	joined bool
}

// matches reports whether what happened starts a workflow with this trigger: a message whose text contains one of
// the keywords, without regard to case (folded) and also inside a word, in the channel or, where the trigger includes
// them, in a thread; a reaction with the emoji in any skin tone and spelling; anybody joining.
func matches(t trigger, what event) bool {
	switch t.kind {
	case triggerMessagePosted:
		if what.reply && !t.includeReplies {
			return false
		}
		text := folded(what.text)
		return slices.ContainsFunc(t.keywords, func(keyword string) bool {
			return keyword != "" && strings.Contains(text, folded(keyword))
		})
	case triggerReactionAdded:
		return t.emoji != "" && what.emoji != "" && validate.EmojiWithoutSkinTone(t.emoji) == validate.EmojiWithoutSkinTone(what.emoji)
	case triggerMemberJoined:
		return what.joined
	}
	return false
}

// folded returns a text with every character as the least of those it equals without regard to case, by Unicode's
// simple case folding: "Σ", "σ" and "ς" become one, and so do "Μ", "μ" and the micro sign "µ". What folds only into
// several characters stays apart: "ß" does not match "ss" (docs/specification.md 3.25).
func folded(text string) string {
	return strings.Map(func(r rune) rune {
		least := r
		for other := unicode.SimpleFold(r); other != r; other = unicode.SimpleFold(other) {
			least = min(least, other)
		}
		return least
	}, text)
}

// start is one run a trigger starts: for whom, and the key that keeps a repetition from starting it twice.
type start struct {
	member uuid.UUID
	key    uuid.UUID
}

// starts returns the runs what happened starts in each workflow it matches, in the order of their key: one for a
// message, keyed by the message; one for a reaction, keyed by who reacted on which message with which emoji, without
// its skin tone; one for each person who joined, keyed by the person and the moment.
func starts(conversationID uuid.UUID, kind string, what *happening) []start {
	var found []start
	switch kind {
	case triggerMessagePosted:
		found = append(found, start{member: what.message.AuthorID, key: uuid.NewSHA1(what.message.ID, []byte(triggerMessagePosted))})
	case triggerReactionAdded:
		name := triggerReactionAdded + "/" + what.reactor.String() + "/" + validate.EmojiWithoutSkinTone(what.emoji)
		found = append(found, start{member: what.reactor, key: uuid.NewSHA1(what.message.ID, []byte(name))})
	case triggerMemberJoined:
		moment := what.joinedAt.UTC().Format(time.RFC3339Nano)
		for _, person := range what.people {
			name := triggerMemberJoined + "/" + person.String() + "/" + moment
			found = append(found, start{member: person, key: uuid.NewSHA1(conversationID, []byte(name))})
		}
	}
	slices.SortFunc(found, func(a, b start) int { return slices.Compare(a.key[:], b.key[:]) })
	return found
}

// variablesOf are the values a run starts with: who it is about, the channel, the time it started and the name of
// the workflow; for a trigger with a message, the message by its ID, which a step reads when it runs, and for a
// reaction its emoji and who wrote the message.
func variablesOf(kind string, conversationID uuid.UUID, name string, at time.Time, one start, what *happening) map[string]value {
	values := map[string]value{
		variableMember:       {Type: typeMember, Value: one.member.String()},
		variableChannel:      {Type: typeChannel, Value: conversationID.String()},
		variableTime:         {Type: typeTime, Value: at.UTC().Format(time.RFC3339Nano)},
		variableWorkflowName: {Type: typeText, Value: name},
	}
	if hasMessage(kind) {
		id := what.message.ID.String()
		values[variableMessage] = value{Type: typeMessage, Value: id}
		values[variableMessageText] = value{Type: typeMessageText, Value: id}
		values[variableMessageLink] = value{Type: typeMessageLink, Value: id}
	}
	if kind == triggerReactionAdded {
		values[variableEmoji] = value{Type: typeText, Value: what.emoji}
		values[variableMessageAuthor] = value{Type: typeMember, Value: what.message.AuthorID.String()}
	}
	return values
}

// candidate is a workflow that may start on what happened, as listed for the channel.
type candidate struct {
	row  dbgen.Workflow
	made definition
	runs bool
	// unknown says what of it only a later release knows; it starts nothing here then.
	unknown error
}

// candidates lists the published workflows with the trigger that are switched on in the channel, with their
// definitions, in the order of their ID. A workflow that holds what only a later release knows says so: it starts
// once a pod of that release takes the job of the next change.
func candidates(ctx context.Context, scope *tenant.Scope, args EventArgs) ([]candidate, error) {
	rows, err := scope.Queries.ListTriggeredWorkflows(ctx, dbgen.ListTriggeredWorkflowsParams{
		SpaceID: scope.Space.ID, ConversationID: args.ConversationID, Kind: args.Trigger,
	})
	if err != nil {
		return nil, fmt.Errorf("list workflows of channel: %w", err)
	}
	found := make([]candidate, 0, len(rows))
	for _, row := range rows {
		made, err := readStored(row.Workflow.Trigger, row.Workflow.Steps)
		one := candidate{row: row.Workflow, made: made, runs: row.Runs}
		if errors.Is(err, errUnknownDefinition) {
			one.unknown = err
		} else if err != nil {
			return nil, err
		}
		found = append(found, one)
	}
	return found, nil
}

// starts reports whether a candidate starts a run now: it runs in the channel, this version knows all of it, and the
// installation does not keep it from running, as it does a workflow with a web request step where outbound integrations
// are off.
func (s *Service) starts(one candidate) bool {
	return one.runs && one.unknown == nil && (s.requests.enabled || len(webRequests(one.made.steps)) == 0)
}

// pendingRun is a run the job is about to store, with the job of the queue that executes it.
type pendingRun struct {
	params dbgen.CreateTriggeredWorkflowRunParams
	args   RunArgs
}

// startTriggered starts the runs of the workflows that matched what happened, as far as it still starts them, and
// returns how many the caps kept from starting. It locks no space: like a start by hand, it lines up behind the starts
// of the space (LockWorkflowRunQuota), holds the conversation and then the message with for key share, as the
// notifications do, and then the workflows it starts shared, in the order of their ID, so that removing, unpublishing
// or switching one off waits for it. What happened is read again under these locks: a message deleted in the meantime
// starts nothing.
func (s *Service) startTriggered(ctx context.Context, args EventArgs, done func(context.Context, pgx.Tx) error) (int, error) {
	capped := 0
	var newer []unknownWorkflow
	err := s.tenants.InSpaceAsSystem(ctx, args.SpaceID, func(scope *tenant.Scope) error {
		capped, newer = 0, nil
		if scope.Space.DeletedAt != nil {
			return nil
		}
		spaceID := scope.Space.ID
		// Without a lock first: most changes start nothing, such as a message without a keyword.
		what, err := readHappening(ctx, scope, args)
		if err != nil || what == nil {
			return err
		}
		listed, err := candidates(ctx, scope, args)
		if err != nil {
			return err
		}
		var chosen []uuid.UUID
		for _, one := range listed {
			switch {
			case !slices.Contains(args.WorkflowIDs, one.row.ID):
			case s.starts(one):
				chosen = append(chosen, one.row.ID)
			case one.runs && one.unknown != nil:
				newer = append(newer, unknownWorkflow{id: one.row.ID, err: one.unknown})
			}
		}
		if len(chosen) == 0 {
			return nil
		}
		if err := scope.Queries.LockWorkflowRunQuota(ctx, spaceID.String()); err != nil {
			return fmt.Errorf("line up for starting runs: %w", err)
		}
		if _, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: spaceID, ID: args.ConversationID}); isNoRows(err) {
			return nil
		} else if err != nil {
			return fmt.Errorf("hold conversation: %w", err)
		}
		if args.MessageID != nil {
			_, err := scope.Queries.HoldMessage(ctx, dbgen.HoldMessageParams{SpaceID: spaceID, ConversationID: args.ConversationID, ID: *args.MessageID})
			if isNoRows(err) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("hold message: %w", err)
			}
		}
		shared := map[uuid.UUID]bool{}
		for _, workflowID := range chosen {
			_, err := scope.Queries.ShareWorkflow(ctx, dbgen.ShareWorkflowParams{SpaceID: spaceID, ID: workflowID})
			if isNoRows(err) {
				continue
			}
			if err != nil {
				return fmt.Errorf("hold workflow: %w", err)
			}
			shared[workflowID] = true
		}
		// Again, now that nothing of it changes before the runs are stored.
		if what, err = readHappening(ctx, scope, args); err != nil || what == nil {
			return err
		}
		if listed, err = candidates(ctx, scope, args); err != nil {
			return err
		}
		now := s.now()
		var pending []pendingRun
		startedInSpace := 0
		for _, one := range listed {
			if !shared[one.row.ID] || !s.starts(one) || len(one.made.steps) == 0 {
				continue
			}
			wanted, err := s.notStarted(ctx, scope, one.row.ID, starts(args.ConversationID, args.Trigger, what))
			if err != nil {
				return err
			}
			if len(wanted) == 0 {
				continue
			}
			counts, err := scope.Queries.CountUnfinishedWorkflowRuns(ctx, dbgen.CountUnfinishedWorkflowRunsParams{SpaceID: spaceID, WorkflowID: one.row.ID})
			if err != nil {
				return fmt.Errorf("count unfinished runs: %w", err)
			}
			room := min(MaxUnfinishedRunsPerWorkflow-int(counts.OfWorkflow), MaxUnfinishedRunsPerSpace-int(counts.OfSpace)-startedInSpace)
			room = max(room, 0)
			if len(wanted) > room {
				if err := countCapped(ctx, scope, one.row.ID, len(wanted)-room); err != nil {
					return err
				}
				capped += len(wanted) - room
				wanted = wanted[:room]
			}
			for _, unit := range wanted {
				run, err := pendingRunOf(args, one, unit, what, now)
				if err != nil {
					return err
				}
				pending = append(pending, run)
			}
			startedInSpace += len(wanted)
		}
		if err := s.store(ctx, scope, pending); err != nil {
			return err
		}
		if capped == 0 {
			// Runs carry their keys: a job worked again starts none twice.
			return nil
		}
		return done(ctx, scope.Tx)
	})
	if errors.Is(err, tenant.ErrSpaceGone) {
		return 0, nil
	}
	if err == nil {
		// A job that failed comes again and meets them again.
		s.leave(ctx, metByEvent, args.SpaceID, newer...)
	}
	return capped, err
}

// notStarted returns those of the runs a workflow would start that no run carries the key of yet: a job that comes
// again for the same change starts nothing twice. The caller holds LockWorkflowRunQuota, under which no other start
// of the space stores a run meanwhile; the unique index of the keys stands behind it.
func (s *Service) notStarted(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID, wanted []start) ([]start, error) {
	keys := make([]uuid.UUID, 0, len(wanted))
	for _, one := range wanted {
		keys = append(keys, one.key)
	}
	started, err := scope.Queries.ListStartedTriggerKeys(ctx, dbgen.ListStartedTriggerKeysParams{SpaceID: scope.Space.ID, WorkflowID: workflowID, Keys: keys})
	if err != nil {
		return nil, fmt.Errorf("look up runs of trigger: %w", err)
	}
	return slices.DeleteFunc(wanted, func(one start) bool { return slices.Contains(started, one.key) }), nil
}

// countCapped notes that the caps kept n runs of a workflow from starting, for its history, which shows the last 24
// hours.
func countCapped(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID, n int) error {
	if err := scope.Queries.CountCappedStart(ctx, dbgen.CountCappedStartParams{SpaceID: scope.Space.ID, WorkflowID: workflowID, Count: int32(n)}); err != nil {
		return fmt.Errorf("count runs kept from starting: %w", err)
	}
	if err := scope.Queries.ForgetOldCappedStarts(ctx, dbgen.ForgetOldCappedStartsParams{SpaceID: scope.Space.ID, WorkflowID: workflowID}); err != nil {
		return fmt.Errorf("forget old count of runs kept from starting: %w", err)
	}
	return nil
}

// pendingRunOf prepares one run of a workflow, with its copy of the trigger and the steps as they are now.
func pendingRunOf(args EventArgs, one candidate, unit start, what *happening, now time.Time) (pendingRun, error) {
	runID, err := uuid.NewV7()
	if err != nil {
		return pendingRun{}, err
	}
	variables, err := json.Marshal(variablesOf(args.Trigger, args.ConversationID, one.row.Name, now, unit, what))
	if err != nil {
		return pendingRun{}, err
	}
	key := unit.key
	first := one.made.steps[0].id
	return pendingRun{
		params: dbgen.CreateTriggeredWorkflowRunParams{
			SpaceID: args.SpaceID, ID: runID, WorkflowID: one.row.ID, WorkflowVersion: one.row.Version,
			ConversationID: args.ConversationID, Trigger: one.row.Trigger, Steps: one.row.Steps, TriggerKey: &key,
			Position: &first, Variables: variables,
		},
		args: RunArgs{SpaceID: args.SpaceID, RunID: runID},
	}, nil
}

// store queues the jobs of the runs in one statement and then stores the runs, each naming its job, in the order of
// their workflow and their key. A job is matched to its run by the run it names: the statement returns the jobs in no
// promised order.
func (s *Service) store(ctx context.Context, scope *tenant.Scope, pending []pendingRun) error {
	if len(pending) == 0 {
		return nil
	}
	jobs := make([]river.InsertManyParams, 0, len(pending))
	for _, run := range pending {
		jobs = append(jobs, river.InsertManyParams{Args: run.args})
	}
	queued, err := s.jobs.InsertManyTx(ctx, scope.Tx, jobs)
	if err != nil {
		return fmt.Errorf("queue runs: %w", err)
	}
	jobOf := make(map[uuid.UUID]int64, len(queued))
	for _, result := range queued {
		var args RunArgs
		if err := json.Unmarshal(result.Job.EncodedArgs, &args); err != nil {
			return fmt.Errorf("read queued job of run: %w", err)
		}
		jobOf[args.RunID] = result.Job.ID
	}
	for _, run := range pending {
		jobID, ok := jobOf[run.params.ID]
		if !ok {
			return fmt.Errorf("no job was queued for run %s", run.params.ID)
		}
		run.params.JobID = &jobID
		if err := scope.Queries.CreateTriggeredWorkflowRun(ctx, run.params); err != nil {
			return fmt.Errorf("store run: %w", err)
		}
	}
	return nil
}
