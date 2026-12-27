// Package workflows holds the workflows of a space (docs/specification.md 3.25): a trigger and steps that a space
// sets up without code and switches on in the channels where they should run, the runs that execute them and the
// history of those runs. Every entry point checks the right of the acting member itself. The package calls
// internal/chat to send, react and add people to channels as the bot of a workflow and to let the bot into channels,
// and internal/spaces for the bots themselves; neither calls it.
//
// Locks are taken in the order space, then the conversations in the order of their ID, then the workflow. A run is
// locked last. Creating, changing, publishing, switching on and removing a workflow wait behind the lock of the
// space: they count toward limits, and switching on changes who belongs to a conversation. The engine holds a
// workflow and a run only while it notes what a step came to, never across the transaction of the step itself.
package workflows

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/authz"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/etag"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/page"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
	"github.com/u-nik/nacho-chat/apps/server/internal/wallclock"
)

// Limits of workflows. Clients read them from x-limits of openapi/openapi.yaml; a test keeps both in step. The
// counts are exact, under the lock of the space; the caps on runs under a lock of their own (Start).
const (
	// MaxWorkflowsPerSpace counts the workflows that are not removed.
	MaxWorkflowsPerSpace         = 50
	MaxWorkflowNameLength        = 80
	MaxWorkflowDescriptionLength = 1000
	MaxStepsPerWorkflow          = 50
	MaxChannelsPerWorkflow       = 25
	MaxWorkflowsPerChannel       = 20
	// MaxUnfinishedRunsPerWorkflow and MaxUnfinishedRunsPerSpace cap the runs that have not ended.
	MaxUnfinishedRunsPerWorkflow = 1000
	MaxUnfinishedRunsPerSpace    = 5000

	// MaxRecordBytes bounds a workflow as its editor saves it, the whole record as JSON: a save carries no more in the
	// body of a request (64 KiB, internal/api). A creation may carry more, a file of up to MaxFileBytes, and makes no
	// workflow its editor could not save.
	MaxRecordBytes = 64 << 10
)

// States of a workflow as the database stores them, and why the system switched one off.
const (
	stateDraft     = string(openapi.WorkflowStateDraft)
	statePublished = string(openapi.WorkflowStatePublished)
	stateDisabled  = string(openapi.WorkflowStateDisabled)

	reasonFailing = string(openapi.WorkflowInactiveReasonFailing)
)

// Jobs is the part of the job client the service needs.
type Jobs interface {
	InsertTx(ctx context.Context, tx pgx.Tx, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
	// InsertManyTx queues the start of workflows for a change, and the runs a trigger starts, each in one statement.
	InsertManyTx(ctx context.Context, tx pgx.Tx, params []river.InsertManyParams) ([]*rivertype.JobInsertResult, error)
	// JobDeleteTx takes back the job of a run that was cancelled.
	JobDeleteTx(ctx context.Context, tx pgx.Tx, id int64) (*rivertype.JobRow, error)
}

// Service is the workflows of all spaces. It counts the runs that end at this pod, and those a cap kept from
// starting (prometheus.Collector). It queues the start of the workflows a change can start (Enqueue).
type Service struct {
	tenants *tenant.Tenants
	jobs    Jobs
	// channels sends what a step sends, as the bot of its workflow.
	channels *chat.Service
	// requests is how web request steps call out (WebRequests); until it is set, none does.
	requests requestSettings
	// public builds the address of an activation of the trigger webhook.
	public *urls.Public
	now    func() time.Time
	ended  *prometheus.CounterVec
	// unknown counts what this version met and could not run, and left logs which workflow it was (stored.go).
	unknown *prometheus.CounterVec
	left    seldom
}

func NewService(tenants *tenant.Tenants, jobs Jobs, channels *chat.Service, public *urls.Public) *Service {
	ended := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_workflow_runs_total",
		Help: "Runs of workflows that ended at this pod, by the trigger that started them and how they ended, and runs a cap kept from starting (capped).",
	}, []string{"trigger", "result"})
	// Every series from the start: a rate over a counter that appears late misses its first increase.
	for trigger := range triggerVariables {
		for _, result := range []string{runSucceeded, runFailed, runCancelled, runExpired, runStopped, runCapped} {
			ended.WithLabelValues(trigger, result)
		}
	}
	return &Service{
		tenants: tenants, jobs: jobs, channels: channels, public: public, now: time.Now, ended: ended, unknown: newUnknownCounter(),
	}
}

func (s *Service) Describe(ch chan<- *prometheus.Desc) {
	s.ended.Describe(ch)
	s.unknown.Describe(ch)
}

func (s *Service) Collect(ch chan<- prometheus.Metric) {
	s.ended.Collect(ch)
	s.unknown.Collect(ch)
}

func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

func invalidField(field, code string) error {
	return apierror.InvalidFields([]apierror.FieldError{{Field: field, Code: code}})
}

// workflowsChanged tells the members of a conversation that what is switched on there is different now; the event
// carries nothing, the browser loads the list (docs/specification.md 5.8).
func workflowsChanged(outbox *tenant.Outbox, spaceID, conversationID uuid.UUID) {
	outbox.Emit(events.ToConversation(spaceID, conversationID), openapi.WorkflowsChangedEvent{
		Type: openapi.WorkflowsChanged, SpaceId: spaceID, ConversationId: conversationID,
	})
}

// tellChannels tells every channel a workflow is switched on in that it is different now.
func tellChannels(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID) error {
	conversations, err := scope.Queries.ListConversationsOfWorkflow(ctx, dbgen.ListConversationsOfWorkflowParams{
		SpaceID: scope.Space.ID, WorkflowID: workflowID,
	})
	if err != nil {
		return fmt.Errorf("list channels of workflow: %w", err)
	}
	for _, conversationID := range conversations {
		workflowsChanged(scope.Outbox, scope.Space.ID, conversationID)
	}
	return nil
}

// record notes in the audit log what happened to a workflow, with the workflow as the target.
func record(ctx context.Context, scope *tenant.Scope, action string, workflowID uuid.UUID, data map[string]any) error {
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetWorkflow, Target: workflowID, Data: data,
	})
}

// inactiveReason says why a workflow starts no run anywhere, nil if it does where it is switched on. A bot that is
// gone comes first: it is the one reason nothing about the workflow itself mends. newer says that only a later release
// knows all of it (needsNewer), which also keeps a draft from being edited here; off that it calls out where the
// installation switched outbound integrations off.
func inactiveReason(state string, botActive, newer, off bool) *openapi.WorkflowInactiveReason {
	reason := openapi.WorkflowInactiveReason("")
	switch {
	case !botActive:
		reason = openapi.WorkflowInactiveReasonBotGone
	case newer:
		reason = openapi.WorkflowInactiveReasonNewerVersion
	case state == stateDraft:
		reason = openapi.WorkflowInactiveReasonDraft
	case off:
		reason = openapi.WorkflowInactiveReasonIntegrationsOff
	case state == stateDisabled:
		reason = openapi.WorkflowInactiveReasonFailing
	default:
		return nil
	}
	return &reason
}

// switchedOff reports whether the installation keeps a workflow with these stored steps from running: it has a web
// request step, and outbound integrations are off.
func (s *Service) switchedOff(steps []byte) bool {
	return !s.requests.enabled && len(requestsOf(steps)) > 0
}

// inactiveInChannel says why a workflow starts no run in one channel: for its own reason, because the channel is
// archived, or because its bot is no longer in the channel.
func inactiveInChannel(state string, botActive, newer, off, channelOpen, botInChannel bool) *openapi.WorkflowInactiveReason {
	reason := inactiveReason(state, botActive, newer, off)
	switch {
	case reason != nil:
	case !channelOpen:
		archived := openapi.WorkflowInactiveReasonArchived
		reason = &archived
	case !botInChannel:
		outside := openapi.WorkflowInactiveReasonNoAccess
		reason = &outside
	}
	return reason
}

// stored is what the queries for one workflow and for a page of them have in common.
type stored struct {
	row          dbgen.Workflow
	botActive    bool
	channelCount int64
}

// views shows workflows with their bot and who created them.
func (s *Service) views(ctx context.Context, scope *tenant.Scope, rows []stored) ([]openapi.Workflow, error) {
	shown := make([]openapi.Workflow, 0, len(rows))
	var ids []uuid.UUID
	for _, one := range rows {
		ids = append(ids, one.row.MemberID, one.row.CreatedBy)
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	for _, one := range rows {
		row := one.row
		off, newer := s.switchedOff(row.Steps), needsNewer(row) != nil
		view := openapi.Workflow{
			Id:              row.ID,
			Etag:            etag.Of(row.Version),
			Name:            row.Name,
			Description:     row.Description,
			Emoji:           row.Emoji,
			TimeZone:        row.TimeZone,
			Bot:             refs[row.MemberID],
			State:           openapi.WorkflowState(row.State),
			InactiveReason:  inactiveReason(row.State, one.botActive, newer, off),
			MentionChannel:  row.MentionChannel,
			ChannelCount:    int(one.channelCount),
			HasSecret:       row.Secret != nil,
			LastScheduledAt: row.LastScheduledAt,
			CreatedBy:       refs[row.CreatedBy],
			CreatedAt:       row.CreatedAt,
			UpdatedAt:       row.UpdatedAt,
		}
		// A workflow that runs nowhere has no next time, even while its job waits: its bot is gone, only a later
		// release knows all of it, or it calls a system outside while outbound integrations are off.
		if row.State == statePublished && one.botActive && !newer && !off {
			view.NextRunAt = row.NextRunAt
		}
		if err := view.Trigger.UnmarshalJSON(row.Trigger); err != nil {
			return nil, fmt.Errorf("read trigger of workflow: %w", err)
		}
		if view.Steps, err = storedSteps(row.Steps); err != nil {
			return nil, err
		}
		shown = append(shown, view)
	}
	return shown, nil
}

// load returns a workflow that is not removed; anything else is not_found.
func load(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID) (stored, error) {
	row, err := scope.Queries.GetWorkflow(ctx, dbgen.GetWorkflowParams{SpaceID: scope.Space.ID, ID: workflowID})
	if isNoRows(err) {
		return stored{}, apierror.NotFound()
	}
	if err != nil {
		return stored{}, fmt.Errorf("load workflow: %w", err)
	}
	return stored{row: row.Workflow, botActive: row.BotActive, channelCount: row.ChannelCount}, nil
}

// show returns a workflow as the API hands it out.
func (s *Service) show(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID) (openapi.Workflow, error) {
	found, err := load(ctx, scope, workflowID)
	if err != nil {
		return openapi.Workflow{}, err
	}
	shown, err := s.views(ctx, scope, []stored{found})
	if err != nil {
		return openapi.Workflow{}, err
	}
	return shown[0], nil
}

// lockWorkflow locks a workflow that is not removed for a change; anything else is not_found. The caller holds the
// lock of the space and has locked the conversations it needs.
func lockWorkflow(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID) (dbgen.Workflow, error) {
	row, err := scope.Queries.LockWorkflow(ctx, dbgen.LockWorkflowParams{SpaceID: scope.Space.ID, ID: workflowID})
	if isNoRows(err) {
		return row, apierror.NotFound()
	}
	if err != nil {
		return row, fmt.Errorf("lock workflow: %w", err)
	}
	return row, nil
}

type cursor struct {
	Name string    `json:"n"`
	ID   uuid.UUID `json:"i"`
}

// List returns a page of the workflows of a space that are not removed, by name.
func (s *Service) List(ctx context.Context, who tenant.Principal, spaceID uuid.UUID, after *string, limit *int) (openapi.WorkflowList, error) {
	var list openapi.WorkflowList
	size, err := page.Limit(limit)
	if err != nil {
		return list, err
	}
	var position cursor
	if err := page.Decode(after, &position); err != nil {
		return list, err
	}
	// PostgreSQL takes no text with a zero byte; a cursor the server handed out never has one.
	if strings.ContainsRune(position.Name, 0) {
		return list, page.InvalidCursor()
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.WorkflowList{Items: []openapi.Workflow{}}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		rows, err := scope.Queries.ListWorkflows(ctx, dbgen.ListWorkflowsParams{
			SpaceID: spaceID, AfterName: position.Name, AfterID: position.ID, MaxRows: int32(size + 1),
		})
		if err != nil {
			return fmt.Errorf("list workflows: %w", err)
		}
		rows, more := page.Next(rows, size)
		found := make([]stored, 0, len(rows))
		for _, row := range rows {
			found = append(found, stored{row: row.Workflow, botActive: row.BotActive, channelCount: row.ChannelCount})
		}
		if list.Items, err = s.views(ctx, scope, found); err != nil {
			return err
		}
		if more {
			last := rows[len(rows)-1]
			if list.NextCursor, err = page.Encode(cursor{Name: last.SortName, ID: last.Workflow.ID}); err != nil {
				return err
			}
		}
		return nil
	})
	return list, err
}

// Get returns a workflow that is not removed.
func (s *Service) Get(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) (openapi.Workflow, error) {
	var view openapi.Workflow
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		var err error
		view, err = s.show(ctx, scope, workflowID)
		return err
	})
	return view, err
}

// saved returns a workflow as a save answers it: with its secret if the save created it.
func saved(view openapi.Workflow, signing *string) (openapi.SavedWorkflow, error) {
	// Through JSON, so that a field the representation gains is never left out of the answer.
	raw, err := json.Marshal(view)
	if err != nil {
		return openapi.SavedWorkflow{}, err
	}
	var answer openapi.SavedWorkflow
	if err := json.Unmarshal(raw, &answer); err != nil {
		return openapi.SavedWorkflow{}, err
	}
	answer.Secret = signing
	return answer, nil
}

// form is what the form of a workflow saves besides its trigger and steps, checked as far as that goes without the
// database.
type form struct {
	name, description, emoji, timeZone string
	mentionChannel                     bool
}

// readForm checks the fields of a workflow that are no trigger and no step.
func readForm(fields *validate.Fields, name, description, emoji, timeZone string, mentionChannel bool) form {
	return readFormAt(fields, func(field string) string { return field }, name, description, emoji, timeZone, mentionChannel)
}

// readFormAt is readForm for fields that a request may carry elsewhere: at says where each is (source.file.name for the
// name of a file).
func readFormAt(fields *validate.Fields, at func(field string) string, name, description, emoji, timeZone string, mentionChannel bool) form {
	read := form{
		name:           fields.Line(at("name"), name, 1, MaxWorkflowNameLength),
		description:    fields.Text(at("description"), description, 0, MaxWorkflowDescriptionLength),
		emoji:          fields.Emoji(at("emoji"), emoji),
		timeZone:       strings.TrimSpace(timeZone),
		mentionChannel: mentionChannel,
	}
	if read.timeZone == "" {
		read.timeZone = time.UTC.String()
	}
	if _, ok := wallclock.Zone(read.timeZone); !ok {
		fields.Add(at("timeZone"), apierror.FieldInvalid)
	}
	return read
}

// Create adds a workflow to the space as a draft, acting as an existing bot or as one created with it: empty, or made
// from a source (a file, a copy of a workflow of the space or a template), which draftOf reads into its trigger and
// steps as a save of a draft reads them; nothing is published, switched on or called. The answer lists the places
// of such a draft that still need a choice. A workflow with a web request step gets its secret, which the answer
// shows once. language is what the browser prefers; it chooses the language of a template unless the account has
// chosen one.
func (s *Service) Create(ctx context.Context, who tenant.Principal, language string, spaceID uuid.UUID, body openapi.WorkflowCreate) (openapi.CreatedWorkflow, error) {
	fields := &validate.Fields{}
	text := func(value *string) string {
		if value == nil {
			return ""
		}
		return *value
	}
	mentionChannel := body.MentionChannel != nil && *body.MentionChannel
	// A copy that does not say may address everybody as the workflow it copies does, as read in its transaction, where
	// whoever copies may let it (inheritMention).
	inheritMention := body.MentionChannel == nil && body.Source != nil && body.Source.Kind == openapi.WorkflowSourceCopy
	var botName, botDescription string
	switch {
	case body.Bot != nil && body.BotId != nil:
		fields.Add("bot", apierror.FieldNotAllowed)
	case body.Bot == nil && body.BotId == nil:
		fields.Add("botId", apierror.FieldRequired)
	case body.Bot != nil:
		botName, botDescription = spaces.BotFields(fields, "bot", *body.Bot)
	}
	var read form
	var made definition
	var file document
	if body.Source == nil {
		read = readForm(fields, text(body.Name), text(body.Description), text(body.Emoji), text(body.TimeZone), mentionChannel)
		var trigger openapi.WorkflowTrigger
		if body.Trigger != nil {
			trigger = *body.Trigger
		}
		var steps []openapi.WorkflowStep
		if body.Steps != nil {
			steps = *body.Steps
		}
		made = readDefinition(fields, trigger, steps, false, s.guard())
	} else {
		// The trigger and the steps come from the source; what the request names besides takes the place of the
		// document's own.
		if body.Trigger != nil {
			fields.Add("trigger", apierror.FieldNotAllowed)
		}
		if body.Steps != nil {
			fields.Add("steps", apierror.FieldNotAllowed)
		}
		file = readSource(fields, *body.Source)
	}
	if err := fields.Err(); err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	workflowID, err := uuid.NewV7()
	if err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	botID := uuid.Nil
	if body.BotId != nil {
		botID = *body.BotId
	} else if botID, err = uuid.NewV7(); err != nil {
		return openapi.CreatedWorkflow{}, err
	}

	var view openapi.Workflow
	var signing *string
	gaps := []openapi.WorkflowGap{}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		signing, gaps = nil, []openapi.WorkflowGap{}
		// What a source fills in stays with this run of the transaction.
		read, made, mentionChannel := read, made, mentionChannel
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		// Only whoever may address everybody at once lets a workflow do it.
		if mentionChannel && !scope.Member.Can(authz.MentionChannel, scope.Settings()) {
			return apierror.Forbidden()
		}
		count, err := scope.Queries.CountWorkflows(ctx, spaceID)
		if err != nil {
			return fmt.Errorf("count workflows: %w", err)
		}
		if count >= MaxWorkflowsPerSpace {
			return apierror.LimitReached("a space has at most 50 workflows")
		}
		origin := map[string]any{}
		if body.Source != nil {
			doc, at, err := s.sourceDocument(ctx, scope, who, language, *body.Source, file, origin)
			if err != nil {
				return err
			}
			if inheritMention {
				mentionChannel = doc.mentionChannel && scope.Member.Can(authz.MentionChannel, scope.Settings())
			}
			fields := &validate.Fields{}
			place := func(own *string, field string) (string, string) {
				if own != nil {
					return *own, field
				}
				return map[string]string{"name": doc.name, "description": doc.description, "emoji": doc.emoji, "timeZone": doc.timeZone}[field], at + "." + field
			}
			name, nameAt := place(body.Name, "name")
			description, descriptionAt := place(body.Description, "description")
			emoji, emojiAt := place(body.Emoji, "emoji")
			zone, zoneAt := place(body.TimeZone, "timeZone")
			paths := map[string]string{"name": nameAt, "description": descriptionAt, "emoji": emojiAt, "timeZone": zoneAt}
			read = readFormAt(fields, func(field string) string { return paths[field] }, name, description, emoji, zone, mentionChannel)
			if made, gaps, err = s.draftOf(ctx, scope, doc, fields, at); err != nil {
				return err
			}
			if err := fields.Err(); err != nil {
				return err
			}
		}
		if body.Bot != nil {
			err = spaces.AddBot(ctx, scope, botID, botName, botDescription)
		} else if err = spaces.LockBot(ctx, scope, botID); isNotFound(err) {
			// The bot is named in the body: one that is not there is a matter of the field, not of the route.
			err = invalidField("botId", apierror.FieldInvalid)
		}
		if err != nil {
			return err
		}
		trigger, list, err := made.stored()
		if err != nil {
			return err
		}
		if err := fitsASave(read, trigger, list, body.Source); err != nil {
			return err
		}
		err = scope.Queries.CreateWorkflow(ctx, dbgen.CreateWorkflowParams{
			SpaceID: spaceID, ID: workflowID, Name: read.name, Description: read.description, Emoji: read.emoji,
			TimeZone: read.timeZone, MemberID: botID, Trigger: trigger, Steps: list,
			MentionChannel: read.mentionChannel, CreatedBy: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("create workflow: %w", err)
		}
		// A secret of its own, also for a copy: the one of the workflow it copies stays with that one.
		if len(webRequests(made.steps)) > 0 {
			created, sealed, err := s.newSecret()
			if err != nil {
				return err
			}
			if err := scope.Queries.SetWorkflowSecret(ctx, dbgen.SetWorkflowSecretParams{SpaceID: spaceID, ID: workflowID, Secret: sealed}); err != nil {
				return fmt.Errorf("give workflow its secret: %w", err)
			}
			signing = &created
		}
		data := map[string]any{"bot": botID.String(), "mentionChannel": read.mentionChannel}
		maps.Copy(data, origin)
		if err := record(ctx, scope, audit.WorkflowCreated, workflowID, data); err != nil {
			return err
		}
		view, err = s.show(ctx, scope, workflowID)
		return err
	})
	if err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	answer, err := saved(view, signing)
	if err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	return createdWith(answer, gaps)
}

// fitsASave refuses a workflow larger than its editor could save (MaxRecordBytes): at the file it came from, at the
// source of a copy or a template, or at the steps of the request.
func fitsASave(read form, trigger, steps []byte, source *openapi.WorkflowSource) error {
	// Written anew without escaping <, > and &, as the editor's save carries them: a mention as it stands, not as the
	// stored form escapes it (\u003c).
	parsed := func(raw []byte) (any, error) {
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var value any
		return value, decoder.Decode(&value)
	}
	triggerValue, err := parsed(trigger)
	if err != nil {
		return err
	}
	stepsValue, err := parsed(steps)
	if err != nil {
		return err
	}
	var record bytes.Buffer
	encoder := json.NewEncoder(&record)
	encoder.SetEscapeHTML(false)
	err = encoder.Encode(map[string]any{
		"name": read.name, "description": read.description, "emoji": read.emoji, "timeZone": read.timeZone,
		"trigger": triggerValue, "steps": stepsValue, "mentionChannel": read.mentionChannel,
	})
	if err != nil {
		return err
	}
	// Encode ends with a line break the save does not carry, and writes U+2028 and U+2029 as six bytes each, which the
	// save carries as the three of UTF-8.
	separators := 3 * (separatorsIn(read.name) + separatorsIn(read.description) + separatorsIn(triggerValue) + separatorsIn(stepsValue))
	if record.Len()-1-separators <= MaxRecordBytes {
		return nil
	}
	switch {
	case source == nil:
		return invalidField("steps", apierror.FieldTooLong)
	case source.Kind == openapi.WorkflowSourceFile:
		return invalidField("source.file", apierror.FieldTooLong)
	default:
		return invalidField("source", apierror.FieldTooLong)
	}
}

// separatorsIn counts the line and paragraph separators (U+2028, U+2029) in the texts of a JSON value.
func separatorsIn(value any) int {
	switch given := value.(type) {
	case string:
		return strings.Count(given, "\u2028") + strings.Count(given, "\u2029")
	case map[string]any:
		count := 0
		for key, inner := range given {
			count += separatorsIn(key) + separatorsIn(inner)
		}
		return count
	case []any:
		count := 0
		for _, inner := range given {
			count += separatorsIn(inner)
		}
		return count
	}
	return 0
}

// readSource checks where a new workflow comes from, as far as that goes without the database: its kind with the one
// field it takes, and the file of a file as readFile reads it.
func readSource(fields *validate.Fields, given openapi.WorkflowSource) document {
	if !given.Kind.Valid() {
		fields.Add("source.kind", apierror.FieldInvalid)
		return document{}
	}
	// A field of another kind is not_allowed as soon as it is there, also empty; the kind's own must say something.
	for _, one := range []struct {
		field           string
		own, given, set bool
	}{
		{"source.file", given.Kind == openapi.WorkflowSourceFile, given.File != nil, given.File != nil},
		{"source.workflowId", given.Kind == openapi.WorkflowSourceCopy, given.WorkflowId != nil, given.WorkflowId != nil && *given.WorkflowId != uuid.Nil},
		{"source.key", given.Kind == openapi.WorkflowSourceTemplate, given.Key != nil, given.Key != nil && *given.Key != ""},
	} {
		switch {
		case !one.own && one.given:
			fields.Add(one.field, apierror.FieldNotAllowed)
		case one.own && !one.set:
			fields.Add(one.field, apierror.FieldRequired)
		}
	}
	if given.Kind == openapi.WorkflowSourceFile && given.File != nil {
		found, _ := readFile(fields, "source.file", *given.File)
		return found
	}
	return document{}
}

// sourceDocument returns the document a new workflow is made from and the field of the request it is read at: the file
// of a file, read before; a workflow of the space as fileOf writes it, for a copy; a template in the language of the
// account. origin is what the audit log notes about where it came from.
func (s *Service) sourceDocument(ctx context.Context, scope *tenant.Scope, who tenant.Principal, language string, given openapi.WorkflowSource, file document, origin map[string]any) (document, string, error) {
	origin["source"] = string(given.Kind)
	switch given.Kind {
	case openapi.WorkflowSourceCopy:
		found, err := load(ctx, scope, *given.WorkflowId)
		if isNotFound(err) {
			// The workflow is named in the body: one that is not one of the space is a matter of the field.
			return document{}, "", invalidField("source.workflowId", apierror.FieldInvalid)
		}
		if err != nil {
			return document{}, "", err
		}
		exported, err := fileOf(ctx, scope, found.row)
		if err != nil {
			return document{}, "", err
		}
		origin["workflow"] = found.row.ID.String()
		doc, err := documentOf(exported)
		doc.mentionChannel = found.row.MentionChannel
		return doc, "source", err
	case openapi.WorkflowSourceTemplate:
		reads, err := readerLanguage(ctx, scope, who, language)
		if err != nil {
			return document{}, "", err
		}
		template, ok, err := s.offeredTemplate(reads, *given.Key)
		if err != nil {
			return document{}, "", err
		}
		if !ok {
			return document{}, "", invalidField("source.key", apierror.FieldInvalid)
		}
		origin["template"] = template.key
		return template.doc, "source", nil
	default:
		return file, "source.file", nil
	}
}

// createdWith returns a workflow as its creation answers it: as a save, with the places that still need a choice.
func createdWith(answer openapi.SavedWorkflow, gaps []openapi.WorkflowGap) (openapi.CreatedWorkflow, error) {
	// Through JSON, as saved does, so that no field is left out.
	raw, err := json.Marshal(answer)
	if err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	var made openapi.CreatedWorkflow
	if err := json.Unmarshal(raw, &made); err != nil {
		return openapi.CreatedWorkflow{}, err
	}
	made.Gaps = gaps
	return made, nil
}

// sameJSON reports whether two documents say the same, whatever the order of their keys: the database stores one
// its own way.
func sameJSON(a, b []byte) bool {
	var left, right any
	if json.Unmarshal(a, &left) != nil || json.Unmarshal(b, &right) != nil {
		return false
	}
	return reflect.DeepEqual(left, right)
}

func isNotFound(err error) bool {
	var refused *apierror.Error
	return errors.As(err, &refused) && refused.Code == apierror.CodeNotFound
}

// storedSteps reads the steps of a workflow as the database keeps them.
func storedSteps(raw []byte) ([]openapi.WorkflowStep, error) {
	steps := []openapi.WorkflowStep{}
	if err := json.Unmarshal(raw, &steps); err != nil {
		return nil, fmt.Errorf("read steps of workflow: %w", err)
	}
	return steps, nil
}

// complete checks what only the database knows of a workflow that is to run, for the member who publishes or saves
// it: its bot is still a member of the space; every member a step names is an active member, and not the bot itself
// where the bot sends to them, lets them choose a button or adds them to a channel, nor a guest where it adds them;
// every channel a step sends into or adds somebody to is one the bot may act in (chat.AdmitBot); and every channel a
// condition or a branch compares with is one whoever saves it sees. It looks at every step of the tree. It locks the
// channels the bot acts in, in the order of their ID, and returns them; the caller holds the lock of the space, locks
// the workflow only after this and then lets the bot into the channels (letIn).
func (s *Service) complete(ctx context.Context, scope *tenant.Scope, workflow stored, made definition) ([]chat.BotChannel, error) {
	// A bot that was removed joins no channel and sends nothing: the workflow runs nowhere any more.
	if !workflow.botActive {
		return nil, apierror.WorkflowInactive(apierror.CodeWorkflowBotGone)
	}
	botID := workflow.row.MemberID
	fields := &validate.Fields{}
	var channels []chat.BotChannel
	missing := map[uuid.UUID]bool{}
	for _, conversationID := range channelsNamed(made.steps) {
		channel, err := chat.AdmitBot(ctx, scope, conversationID, botID)
		if errors.Is(err, chat.ErrNoSuchChannel) {
			missing[conversationID] = true
			continue
		}
		if err != nil {
			return nil, err
		}
		channels = append(channels, channel)
	}
	// A condition only compares with a channel: the bot joins none of them, and they need no lock.
	unseen := map[uuid.UUID]bool{}
	for _, conversationID := range channelsCompared(made.steps) {
		err := chat.CheckChannel(ctx, scope, conversationID)
		if errors.Is(err, chat.ErrNoSuchChannel) {
			unseen[conversationID] = true
			continue
		}
		if err != nil {
			return nil, err
		}
	}
	// gone is who is no active member, absent who is not even there for a comparison; guests a bot adds nowhere.
	gone, absent, guests := map[uuid.UUID]bool{}, map[uuid.UUID]bool{}, map[uuid.UUID]bool{}
	if named := membersNamed(made.steps); len(named) > 0 {
		refs, err := chat.MemberRefs(ctx, scope, named)
		if err != nil {
			return nil, err
		}
		for _, memberID := range named {
			ref, ok := refs[memberID]
			absent[memberID] = !ok || ref.Status != openapi.MemberStatusActive
			gone[memberID] = absent[memberID] || memberID == botID
			guests[memberID] = ok && ref.Guest
		}
	}
	walk(made.steps, "steps", func(one step, at string) {
		path := at + "."
		for k, memberID := range choosersNamed(one) {
			if gone[memberID] {
				fields.Add(fmt.Sprintf("%schoosers.memberIds[%d]", path, k), apierror.FieldInvalid)
			}
		}
		if id := addedMember(one); id != nil && (gone[*id] || guests[*id]) {
			fields.Add(path+"member.memberId", apierror.FieldInvalid)
		}
		if id := addedTo(one); id != nil && missing[*id] {
			fields.Add(path+"channel.conversationId", apierror.FieldInvalid)
		}
		compared := func(prefix string, comparisons []openapi.WorkflowComparison) {
			for j, comparison := range comparisons {
				at := fmt.Sprintf("%sconditions[%d].", prefix, j)
				if comparison.MemberId != nil && absent[*comparison.MemberId] {
					fields.Add(at+"memberId", apierror.FieldInvalid)
				}
				if comparison.ConversationId != nil && unseen[*comparison.ConversationId] {
					fields.Add(at+"conversationId", apierror.FieldInvalid)
				}
			}
		}
		compared(path, comparisonsOf(one))
		for b, branch := range branchesOf(one) {
			compared(fmt.Sprintf("%sbranches[%d].", path, b), branch.Conditions)
		}
		to := one.destination()
		if to == nil {
			return
		}
		if to.ConversationId != nil && missing[*to.ConversationId] {
			fields.Add(path+"to.conversationId", apierror.FieldInvalid)
		}
		if to.MemberId != nil && gone[*to.MemberId] {
			fields.Add(path+"to.memberId", apierror.FieldInvalid)
		}
	})
	return channels, fields.Err()
}

// mayPostWhere is posting_restricted unless whoever publishes or saves a workflow may post in every channel it posts in
// from then on without a further question (admitted): those it is switched on in, and those its steps name to send into.
// Whoever could change the text of a workflow without that right would post through it. A channel a step adds somebody to
// needs no such right.
func mayPostWhere(ctx context.Context, scope *tenant.Scope, workflowID uuid.UUID, made definition) error {
	channels, err := scope.Queries.ListConversationsOfWorkflow(ctx, dbgen.ListConversationsOfWorkflowParams{SpaceID: scope.Space.ID, WorkflowID: workflowID})
	if err != nil {
		return fmt.Errorf("list channels of workflow: %w", err)
	}
	return chat.CheckPosting(ctx, scope, append(channels, channelsSentInto(made.steps)...)...)
}

// letIn puts the bot of a workflow into the channels its steps name, where it is not yet.
func (s *Service) letIn(ctx context.Context, scope *tenant.Scope, channels []chat.BotChannel, botID uuid.UUID) error {
	for _, channel := range channels {
		if err := s.channels.LetBotIn(ctx, scope, channel, botID); err != nil {
			return err
		}
	}
	return nil
}

// Update saves the whole record of a workflow, based on the state the caller has read. A draft may be incomplete;
// a workflow that is published or switched off must pass the checks of publishing. The first save with a web
// request step gives the workflow its secret, which the answer shows once.
func (s *Service) Update(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID, ifMatch *string, body openapi.WorkflowUpdate) (openapi.SavedWorkflow, error) {
	fields := &validate.Fields{}
	read := readForm(fields, body.Name, body.Description, body.Emoji, body.TimeZone, body.MentionChannel)
	// What a draft must be, every workflow must be.
	readDefinition(fields, body.Trigger, body.Steps, false, s.guard())
	if err := fields.Err(); err != nil {
		return openapi.SavedWorkflow{}, err
	}
	version, err := etag.Version(ifMatch)
	if err != nil {
		return openapi.SavedWorkflow{}, err
	}

	var view openapi.Workflow
	var signing *string
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		view, signing = openapi.Workflow{}, nil
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		// Read before its lock, because the channels its steps name are locked first. Under the lock of the space
		// nothing but the engine changes a workflow, and the engine changes neither its steps nor its bot.
		current, err := load(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		if current.row.Version != version {
			return apierror.PreconditionFailed()
		}
		runs := current.row.State != stateDraft
		fields := &validate.Fields{}
		made := readDefinition(fields, body.Trigger, body.Steps, runs, s.guard())
		if err := fields.Err(); err != nil {
			return err
		}
		calls := len(webRequests(made.steps)) > 0
		// Nothing calls out where the installation switched it off: a workflow that may run gains no such step.
		if runs && calls && !s.requests.enabled {
			return apierror.IntegrationsOff()
		}
		before, err := triggerOf(current.row.Trigger)
		if err != nil {
			return err
		}
		// The kind of the trigger decides what starts a run and which variables there are: it changes only while
		// nothing runs.
		if runs && made.trigger.kind != before {
			return invalidField("trigger.kind", apierror.FieldNotAllowed)
		}
		var channels []chat.BotChannel
		if runs {
			if channels, err = s.complete(ctx, scope, current, made); err != nil {
				return err
			}
			if err := mayPostWhere(ctx, scope, workflowID, made); err != nil {
				return err
			}
		}
		row, err := lockWorkflow(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		if row.Version != version {
			return apierror.PreconditionFailed()
		}
		if err := s.letIn(ctx, scope, channels, row.MemberID); err != nil {
			return err
		}
		trigger, list, err := made.stored()
		if err != nil {
			return err
		}
		var changed []string
		for _, field := range []struct {
			name    string
			differs bool
		}{
			{"name", read.name != row.Name},
			{"description", read.description != row.Description},
			{"emoji", read.emoji != row.Emoji},
			{"timeZone", read.timeZone != row.TimeZone},
			{"trigger", !sameJSON(trigger, row.Trigger)},
			{"steps", !sameJSON(list, row.Steps)},
			{"mentionChannel", read.mentionChannel != row.MentionChannel},
		} {
			if field.differs {
				changed = append(changed, field.name)
			}
		}
		// Only whoever may address everybody at once lets a workflow do it; leaving it as it is needs no right.
		if read.mentionChannel && !row.MentionChannel && !scope.Member.Can(authz.MentionChannel, scope.Settings()) {
			return apierror.Forbidden()
		}
		// Another schedule or time zone of a published workflow replaces the job of its next time.
		if row.State == statePublished && (slices.Contains(changed, "trigger") || slices.Contains(changed, "timeZone")) {
			if err := s.plan(ctx, scope, row, made.trigger, read.timeZone); err != nil {
				return err
			}
		}
		// The first web request step brings the secret of the workflow, one for all its steps.
		if calls && row.Secret == nil {
			created, sealed, err := s.newSecret()
			if err != nil {
				return err
			}
			if err := scope.Queries.SetWorkflowSecret(ctx, dbgen.SetWorkflowSecretParams{SpaceID: spaceID, ID: workflowID, Secret: sealed}); err != nil {
				return fmt.Errorf("give workflow its secret: %w", err)
			}
			signing = &created
		}
		if len(changed) == 0 {
			view, err = s.show(ctx, scope, workflowID)
			return err
		}
		err = scope.Queries.UpdateWorkflow(ctx, dbgen.UpdateWorkflowParams{
			SpaceID: spaceID, ID: workflowID, Name: read.name, Description: read.description, Emoji: read.emoji,
			TimeZone: read.timeZone, Trigger: trigger, Steps: list, MentionChannel: read.mentionChannel,
		})
		if err != nil {
			return fmt.Errorf("update workflow: %w", err)
		}
		// A draft that no longer starts from a webhook keeps no address: one that got out would start it again once
		// the trigger is set back. Switching back leaves its activations without one until "New address", and also
		// ends what a pod of the previous release left behind when it changed the trigger without ending them.
		if (before == triggerWebhook) != (made.trigger.kind == triggerWebhook) {
			if err := scope.Queries.EndWorkflowAddresses(ctx, dbgen.EndWorkflowAddressesParams{SpaceID: spaceID, WorkflowID: workflowID}); err != nil {
				return fmt.Errorf("end addresses of workflow: %w", err)
			}
		}
		if err := record(ctx, scope, audit.WorkflowUpdated, workflowID, map[string]any{"changed": changed}); err != nil {
			return err
		}
		// What the channels show of a published workflow: its name, emoji, description and trigger, of its steps the
		// hosts they call and whether they send the text of a message there, and the form a start by hand opens.
		shows := func(field string) bool {
			return slices.Contains([]string{"name", "emoji", "description", "trigger"}, field)
		}
		was := requestsOf(row.Steps)
		sends := !slices.Equal(hostsCalled(was), hostsCalled(made.steps)) || sendsMessageText(was) != sendsMessageText(made.steps)
		asks := made.trigger.kind == triggerManual && !reflect.DeepEqual(startForm(row.Steps), startForm(list))
		if row.State == statePublished && (slices.ContainsFunc(changed, shows) || sends || asks) {
			if err := tellChannels(ctx, scope, workflowID); err != nil {
				return err
			}
		}
		view, err = s.show(ctx, scope, workflowID)
		return err
	})
	if err != nil {
		return openapi.SavedWorkflow{}, err
	}
	return saved(view, signing)
}

// Publish lets a workflow run in the channels it is switched on in, after checking everything it needs for that.
// Publishing a workflow the system switched off switches it on again; publishing a published one changes nothing.
func (s *Service) Publish(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) (openapi.Workflow, error) {
	var view openapi.Workflow
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		// Read before its lock, as in Update.
		current, err := load(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		var trigger openapi.WorkflowTrigger
		if err := trigger.UnmarshalJSON(current.row.Trigger); err != nil {
			return fmt.Errorf("read trigger of workflow: %w", err)
		}
		steps, err := storedSteps(current.row.Steps)
		if err != nil {
			return err
		}
		fields := &validate.Fields{}
		made := readDefinition(fields, trigger, steps, true, s.guard())
		if err := fields.Err(); err != nil {
			return err
		}
		hosts := hostsCalled(made.steps)
		if len(hosts) > 0 && !s.requests.enabled {
			return apierror.IntegrationsOff()
		}
		channels, err := s.complete(ctx, scope, current, made)
		if err != nil {
			return err
		}
		if err := mayPostWhere(ctx, scope, workflowID, made); err != nil {
			return err
		}
		row, err := lockWorkflow(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		if err := s.letIn(ctx, scope, channels, row.MemberID); err != nil {
			return err
		}
		if row.State != statePublished {
			// A schedule starts with the job of its next time; one whose time has passed is refused first.
			if err := s.plan(ctx, scope, row, made.trigger, row.TimeZone); err != nil {
				return err
			}
			// The hosts it calls, never a path, a query or the secret.
			var data map[string]any
			if len(hosts) > 0 {
				data = map[string]any{"hosts": hosts}
			}
			if err := s.setState(ctx, scope, row, statePublished, audit.WorkflowPublished, data); err != nil {
				return err
			}
		}
		view, err = s.show(ctx, scope, workflowID)
		return err
	})
	return view, err
}

// Unpublish makes a workflow a draft again: it starts no run, stays switched on where it was, and a run that is
// under way goes on. Unpublishing a draft changes nothing.
func (s *Service) Unpublish(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		row, err := lockWorkflow(ctx, scope, workflowID)
		if err != nil || row.State == stateDraft {
			return err
		}
		if err := s.unplan(ctx, scope, row); err != nil {
			return err
		}
		return s.setState(ctx, scope, row, stateDraft, audit.WorkflowUnpublished, nil)
	})
}

// setState publishes or unpublishes a locked workflow, notes it in the audit log with data and tells the channels it
// is switched on in.
func (s *Service) setState(ctx context.Context, scope *tenant.Scope, row dbgen.Workflow, state, action string, data map[string]any) error {
	err := scope.Queries.SetWorkflowState(ctx, dbgen.SetWorkflowStateParams{SpaceID: row.SpaceID, ID: row.ID, State: state})
	if err != nil {
		return fmt.Errorf("set state of workflow: %w", err)
	}
	if err := record(ctx, scope, action, row.ID, data); err != nil {
		return err
	}
	return tellChannels(ctx, scope, row.ID)
}

// ReissueSecret gives a workflow a new secret, shown in the answer and nowhere else. Every call of its web request
// steps prepared from now on is signed with it; one prepared before may go out once with the old one, and a refusal
// of it is tried again with the new one unless it was its last attempt (secretReplaced). The secret is no field of
// the form: the version stays.
func (s *Service) ReissueSecret(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) (openapi.WorkflowSecret, error) {
	signing, sealed, err := s.newSecret()
	if err != nil {
		return openapi.WorkflowSecret{}, err
	}
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space first, as every change of a workflow takes it (AGENTS.md).
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if _, err := lockWorkflow(ctx, scope, workflowID); err != nil {
			return err
		}
		if err := scope.Queries.SetWorkflowSecret(ctx, dbgen.SetWorkflowSecretParams{SpaceID: spaceID, ID: workflowID, Secret: sealed}); err != nil {
			return fmt.Errorf("replace secret of workflow: %w", err)
		}
		return record(ctx, scope, audit.WorkflowReissued, workflowID, nil)
	})
	if err != nil {
		return openapi.WorkflowSecret{}, err
	}
	return openapi.WorkflowSecret{Secret: signing}, nil
}

// Remove ends a workflow: it is switched on nowhere any more, and its runs that have not ended are cancelled. Its
// bot and what it wrote stay.
func (s *Service) Remove(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) error {
	cancelled, trigger := 0, ""
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		row, err := lockWorkflow(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		// Before its activations go: the channels hear that it went.
		if err := tellChannels(ctx, scope, workflowID); err != nil {
			return err
		}
		if err := s.unplan(ctx, scope, row); err != nil {
			return err
		}
		if err := scope.Queries.RemoveWorkflow(ctx, dbgen.RemoveWorkflowParams{SpaceID: spaceID, ID: workflowID}); err != nil {
			return fmt.Errorf("remove workflow: %w", err)
		}
		if err := scope.Queries.DeleteWorkflowChannels(ctx, dbgen.DeleteWorkflowChannelsParams{SpaceID: spaceID, WorkflowID: workflowID}); err != nil {
			return fmt.Errorf("switch removed workflow off: %w", err)
		}
		jobs, err := scope.Queries.CancelWorkflowRuns(ctx, dbgen.CancelWorkflowRunsParams{SpaceID: spaceID, WorkflowID: workflowID})
		if err != nil {
			return fmt.Errorf("cancel runs of removed workflow: %w", err)
		}
		for _, run := range jobs {
			if err := s.dropJob(ctx, scope, run.JobID); err != nil {
				return err
			}
			// Buttons a run waited for take no choice any more.
			if err := s.closeButtons(ctx, scope, run.WaitingMessageID); err != nil {
				return err
			}
		}
		kind, err := triggerOf(row.Trigger)
		if err != nil {
			return err
		}
		cancelled, trigger = len(jobs), kind
		return record(ctx, scope, audit.WorkflowRemoved, workflowID, map[string]any{"cancelledRuns": len(jobs)})
	})
	if err == nil && cancelled > 0 {
		s.ended.WithLabelValues(trigger, runCancelled).Add(float64(cancelled))
	}
	return err
}

// closeButtons queues the job that closes the buttons a cancelled run waited for, if it waited for any. A job and not
// the lock of the message here: the message comes before the run and the workflow, which the caller holds already.
func (s *Service) closeButtons(ctx context.Context, scope *tenant.Scope, messageID *uuid.UUID) error {
	if messageID == nil {
		return nil
	}
	if _, err := s.jobs.InsertTx(ctx, scope.Tx, chat.ActionsCloseArgs{SpaceID: scope.Space.ID, MessageID: *messageID}, nil); err != nil {
		return fmt.Errorf("queue closing of buttons: %w", err)
	}
	return nil
}

// dropJob deletes the job a run or a schedule no longer needs. One that is running right now stays: it finds that it
// is no longer the one due.
func (s *Service) dropJob(ctx context.Context, scope *tenant.Scope, jobID *int64) error {
	if jobID == nil {
		return nil
	}
	_, err := s.jobs.JobDeleteTx(ctx, scope.Tx, *jobID)
	if err == nil || errors.Is(err, rivertype.ErrNotFound) || errors.Is(err, rivertype.ErrJobRunning) {
		return nil
	}
	return fmt.Errorf("drop job of workflow: %w", err)
}
