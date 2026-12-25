package workflows

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// The trigger webhook (docs/specification.md 3.25): a system outside starts a workflow in one channel with one call of
// the address of its activation there, POST /hooks/workflows/{activationId}/{secret}, and hands it values. The address
// is the credential, as for an incoming webhook (3.23): shown once, kept as the SHA-256 of its secret and compared in
// constant time. A wrong secret, an unknown activation and one that does not run all answer the same not_found. The
// call checks the form of what it hands over and nothing about who or what is in the space: it looks an email address
// up among the active members and hands the run the member, never the address, and the run checks before its first
// step that every member and channel leads somewhere (invalid_input). The answer is the same in every case.

// noSecret stands in for the hash of a secret where there is none to compare with: the comparison then takes as long
// as with one.
var noSecret = make([]byte, sha256.Size)

// Hook is the activation of a workflow whose address a call presented, its secret checked (VerifyHook). Only
// VerifyHook makes one.
type Hook struct {
	id      uuid.UUID
	spaceID uuid.UUID
	// hash is that of the presented secret: the start compares it again under its locks, so that a call that comes
	// while the activation gets a new address does not start a run with the old one.
	hash []byte
}

// ID is the activation's; the rate limit of its calls counts by it.
func (h Hook) ID() uuid.UUID {
	return h.id
}

// VerifyHook returns the activation an address names, if the secret it presents is the activation's. An unknown
// activation, a malformed address, a wrong secret and one whose channel or space is deleted are all not_found, alike;
// whether the workflow runs there, the start asks in the space. The secret is compared in constant time.
func (s *Service) VerifyHook(ctx context.Context, activationID, presented string) (Hook, error) {
	id, parseErr := uuid.Parse(activationID)
	hash, wellFormed := secret.HashToken(presented)
	if !wellFormed {
		hash = noSecret
	}
	stored := noSecret
	var row dbgen.WorkflowHookOfRow
	found := false
	if parseErr == nil {
		err := s.tenants.Unbound(ctx, func(_ pgx.Tx, queries *dbgen.Queries) error {
			stored, found = noSecret, false
			var err error
			row, err = queries.WorkflowHookOf(ctx, id)
			if isNoRows(err) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("look up address of workflow: %w", err)
			}
			found = true
			stored = row.SecretHash
			return nil
		})
		if err != nil {
			return Hook{}, err
		}
	}
	matches := subtle.ConstantTimeCompare(hash, stored) == 1
	if !found || !wellFormed || !matches {
		return Hook{}, apierror.NotFound()
	}
	return Hook{id: row.ID, spaceID: row.SpaceID, hash: hash}, nil
}

// HookCall is what a call of the address brings: the JSON object of its body, by key, and the header
// Idempotency-Key, nil without one.
type HookCall struct {
	Body           map[string]json.RawMessage
	IdempotencyKey *string
}

// StartFromHook starts a run of the workflow of a verified activation in its channel, with the values the call hands
// over. A call that comes again with the same Idempotency-Key returns the run of the first and starts nothing, before
// its values are checked against the variables as they are now. An
// activation whose workflow does not run there, or no longer starts from a webhook, is not_found like one that does
// not exist; an archived channel is conversation_archived; beyond the caps of unfinished runs the call is
// rate_limited, and the history of the workflow counts it.
//
// It locks no space: like every start it lines up behind the starts of the space (LockWorkflowRunQuota), holds the
// conversation with for key share and then the workflow shared, so that switching it off, a new address, removing or
// unpublishing it waits for the run and then finds it.
func (s *Service) StartFromHook(ctx context.Context, hook Hook, call HookCall) (openapi.WorkflowHookStarted, error) {
	if call.IdempotencyKey != nil && !validate.IdempotencyKey(*call.IdempotencyKey) {
		return openapi.WorkflowHookStarted{}, apierror.InvalidRequest("Idempotency-Key takes 1 to 255 visible ASCII characters")
	}
	runID, err := uuid.NewV7()
	if err != nil {
		return openapi.WorkflowHookStarted{}, err
	}
	var started openapi.WorkflowHookStarted
	var newer unknownWorkflow
	capped := false
	err = s.tenants.InSpaceAsSystem(ctx, hook.spaceID, func(scope *tenant.Scope) error {
		started = openapi.WorkflowHookStarted{}
		newer = unknownWorkflow{}
		capped = false
		if scope.Space.DeletedAt != nil {
			return apierror.NotFound()
		}
		spaceID := scope.Space.ID
		// One after the other per space: the caps and the key hold for both of two at once.
		if err := scope.Queries.LockWorkflowRunQuota(ctx, spaceID.String()); err != nil {
			return fmt.Errorf("line up for starting a run: %w", err)
		}
		// Without a lock first, for the conversation and the workflow it names.
		named, err := scope.Queries.GetWorkflowHook(ctx, dbgen.GetWorkflowHookParams{SpaceID: spaceID, ID: hook.id})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load activation of workflow: %w", err)
		}
		if _, err := scope.Queries.HoldConversation(ctx, dbgen.HoldConversationParams{SpaceID: spaceID, ID: named.ConversationID}); isNoRows(err) {
			return apierror.NotFound()
		} else if err != nil {
			return fmt.Errorf("hold conversation: %w", err)
		}
		row, err := scope.Queries.ShareWorkflow(ctx, dbgen.ShareWorkflowParams{SpaceID: spaceID, ID: named.WorkflowID})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("hold workflow: %w", err)
		}
		// Again, now that switching off and a new address wait for this start: the address still has to be the
		// activation's.
		current, err := scope.Queries.GetWorkflowHook(ctx, dbgen.GetWorkflowHookParams{SpaceID: spaceID, ID: hook.id})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load activation of workflow: %w", err)
		}
		stored := current.SecretHash
		if stored == nil {
			stored = noSecret
		}
		if subtle.ConstantTimeCompare(hook.hash, stored) != 1 {
			return apierror.NotFound()
		}
		workflow, err := load(ctx, scope, row.ID)
		if err != nil {
			return err
		}
		// Also a trigger only a later release knows: that one is no webhook of this version.
		if kind, err := triggerOf(row.Trigger); err != nil {
			return err
		} else if kind != triggerWebhook {
			return apierror.NotFound()
		}
		channel, err := scope.Queries.GetWorkflowChannel(ctx, dbgen.GetWorkflowChannelParams{
			SpaceID: spaceID, WorkflowID: row.ID, ConversationID: current.ConversationID,
		})
		if isNoRows(err) {
			return apierror.NotFound()
		}
		if err != nil {
			return fmt.Errorf("load activation of workflow: %w", err)
		}
		// A workflow that does not run in the channel answers like an address that does not exist; only an archived
		// channel says so, as for an incoming webhook.
		if inactiveInChannel(row.State, workflow.botActive, false, s.switchedOff(row.Steps), true, channel.BotInChannel) != nil {
			return apierror.NotFound()
		}
		var key *uuid.UUID
		if call.IdempotencyKey != nil {
			// From the activation and the key: two activations of one workflow keep their keys apart. Before the values
			// are checked: a call that comes again gets its first run, also after the variables of the trigger changed or a
			// later release wrote the workflow.
			named := uuid.NewSHA1(hook.id, []byte(*call.IdempotencyKey))
			existing, err := scope.Queries.GetWorkflowRunByTriggerKey(ctx, dbgen.GetWorkflowRunByTriggerKeyParams{
				SpaceID: spaceID, WorkflowID: row.ID, TriggerKey: &named,
			})
			if err == nil {
				started.RunId = existing
				return nil
			}
			if !isNoRows(err) {
				return fmt.Errorf("look up run of key: %w", err)
			}
			key = &named
		}
		if err := needsNewer(row); err != nil {
			if !channel.ChannelOpen {
				return apierror.ConversationArchived()
			}
			// It would run here otherwise. Not "no such address": during a rollout the next pod may know the
			// workflow, so the call is worth another try.
			newer = unknownWorkflow{id: row.ID, err: err}
			return apierror.TemporarilyUnavailable("the workflow needs a newer version of the server", unknownDefinitionRetry)
		}
		made, err := readStored(row.Trigger, row.Steps)
		if err != nil {
			return err
		}
		if len(made.steps) == 0 {
			// A published workflow has a step; this would be a row nobody checked.
			return fmt.Errorf("published workflow %s has no step", row.ID)
		}
		values, err := hookValues(ctx, scope, made.trigger.variables, call.Body)
		if err != nil {
			return err
		}
		if !channel.ChannelOpen {
			return apierror.ConversationArchived()
		}
		counts, err := scope.Queries.CountUnfinishedWorkflowRuns(ctx, dbgen.CountUnfinishedWorkflowRunsParams{SpaceID: spaceID, WorkflowID: row.ID})
		if err != nil {
			return fmt.Errorf("count unfinished runs: %w", err)
		}
		if counts.OfWorkflow >= MaxUnfinishedRunsPerWorkflow || counts.OfSpace >= MaxUnfinishedRunsPerSpace {
			// The count stays, the call is refused: the history says how many did not start.
			capped = true
			return countCapped(ctx, scope, row.ID, 1)
		}
		values[variableChannel] = value{Type: typeChannel, Value: current.ConversationID.String()}
		values[variableTime] = value{Type: typeTime, Value: s.now().UTC().Format(time.RFC3339Nano)}
		values[variableWorkflowName] = value{Type: typeText, Value: row.Name}
		variables, err := json.Marshal(values)
		if err != nil {
			return err
		}
		first := made.steps[0].id
		pending := pendingRun{
			params: dbgen.CreateTriggeredWorkflowRunParams{
				SpaceID: spaceID, ID: runID, WorkflowID: row.ID, WorkflowVersion: row.Version,
				ConversationID: current.ConversationID, Trigger: row.Trigger, Steps: row.Steps, TriggerKey: key,
				Position: &first, Variables: variables,
			},
			args: RunArgs{SpaceID: spaceID, RunID: runID},
		}
		if err := s.store(ctx, scope, []pendingRun{pending}); err != nil {
			return err
		}
		started.RunId = runID
		return nil
	})
	s.leave(ctx, metByWebhook, hook.spaceID, newer)
	// The space went for good while the call came.
	if errors.Is(err, tenant.ErrSpaceGone) {
		return openapi.WorkflowHookStarted{}, apierror.NotFound()
	}
	if err != nil {
		return openapi.WorkflowHookStarted{}, err
	}
	if capped {
		s.ended.WithLabelValues(triggerWebhook, runCapped).Inc()
		return openapi.WorkflowHookStarted{}, apierror.RateLimited(capRetry)
	}
	return started, nil
}

// hookValues checks what a call hands over against the variables of the trigger and returns them as a run keeps them,
// each as trigger.data.<key>; keys the trigger does not declare are left out. A value is a JSON string: a text of at
// most MaxTriggerTextLength characters as messages store text, the ID of a member or a channel, or an email address
// of at most MaxTriggerEmailLength bytes with one @ and something before and after it. A required variable is there
// and not empty; one that is not required and left out is empty. Each gap is a field error named by its key. An
// email address becomes the active member of the space who has it, compared without regard to case, or uuid.Nil,
// which no member has: the run then fails before its first step, as for an ID that leads nowhere, and the answer of
// the call is the same.
func hookValues(ctx context.Context, scope *tenant.Scope, declared []openapi.WorkflowTriggerVariable, body map[string]json.RawMessage) (map[string]value, error) {
	fields := &validate.Fields{}
	values := make(map[string]value, len(declared)+3)
	var emails []string
	for _, one := range declared {
		given := ""
		if raw, ok := body[one.Key]; ok {
			// A string and nothing else: no number, no null, no object, no array.
			if trimmed := bytes.TrimSpace(raw); len(trimmed) == 0 || trimmed[0] != '"' || json.Unmarshal(trimmed, &given) != nil {
				fields.Add(one.Key, apierror.FieldInvalid)
				continue
			}
		}
		minLength := 0
		if one.Required {
			minLength = 1
		}
		name := variableData + one.Key
		if one.Type == openapi.VariableText {
			values[name] = value{Type: typeText, Value: fields.Text(one.Key, given, minLength, MaxTriggerTextLength)}
			continue
		}
		given = strings.TrimSpace(given)
		held := value{Type: dataType(one.Type)}
		switch {
		case given == "":
			if one.Required {
				fields.Add(one.Key, apierror.FieldRequired)
			}
		case one.Type == openapi.VariableMemberEmail:
			switch {
			case len(given) > MaxTriggerEmailLength:
				fields.Add(one.Key, apierror.FieldTooLong)
			case !emailForm(given):
				fields.Add(one.Key, apierror.FieldInvalid)
			default:
				// Looked up once the call has passed every check.
				held.Value = given
				emails = append(emails, name)
			}
		default:
			id, err := uuid.Parse(given)
			if err != nil {
				fields.Add(one.Key, apierror.FieldInvalid)
			} else {
				held.Value = id.String()
			}
		}
		values[name] = held
	}
	if err := fields.Err(); err != nil {
		return nil, err
	}
	for _, name := range emails {
		member, err := scope.Queries.FindActiveMemberByEmail(ctx, dbgen.FindActiveMemberByEmailParams{SpaceID: scope.Space.ID, Email: values[name].Value})
		if isNoRows(err) {
			member = uuid.Nil
		} else if err != nil {
			return nil, fmt.Errorf("look up member by address: %w", err)
		}
		values[name] = value{Type: typeMember, Value: member.String()}
	}
	return values, nil
}

// emailForm checks an email address for its form only: one @, with something before and after it, and nothing that
// cannot be seen in an address, a control character such as NUL included.
func emailForm(address string) bool {
	at := strings.IndexByte(address, '@')
	return at > 0 && at < len(address)-1 && strings.Count(address, "@") == 1 && !validate.HasInvisible(address)
}

// checkInput checks, before the first step of a run that a call of the trigger webhook started, that every member and
// channel the call handed over leads somewhere: a person active in the space, by ID as by address, and a channel of it
// that is not deleted. It returns invalid_input where one does not, nothing otherwise. A variable the call left empty
// leads nowhere only where a step needs its member (left).
func checkInput(ctx context.Context, scope *tenant.Scope, values map[string]value) (openapi.WorkflowRunFailure, error) {
	var members, channels []uuid.UUID
	malformed := false
	for name, held := range values {
		if !strings.HasPrefix(name, variableData) || held.Value == "" || (held.Type != typeMember && held.Type != typeChannel) {
			continue
		}
		id, err := uuid.Parse(held.Value)
		if err != nil {
			// The call checked the form of every ID; one that does not parse leads nowhere all the same.
			malformed = true
			continue
		}
		switch {
		case held.Type == typeMember && !slices.Contains(members, id):
			members = append(members, id)
		case held.Type == typeChannel && !slices.Contains(channels, id):
			channels = append(channels, id)
		}
	}
	if malformed {
		return openapi.WorkflowRunFailureInvalidInput, nil
	}
	if len(members) > 0 {
		active, err := scope.Queries.CountActivePeopleIn(ctx, dbgen.CountActivePeopleInParams{SpaceID: scope.Space.ID, Ids: members})
		if err != nil {
			return "", fmt.Errorf("check members of call: %w", err)
		}
		if active != int64(len(members)) {
			return openapi.WorkflowRunFailureInvalidInput, nil
		}
	}
	if len(channels) > 0 {
		live, err := scope.Queries.CountLiveChannelsIn(ctx, dbgen.CountLiveChannelsInParams{SpaceID: scope.Space.ID, Ids: channels})
		if err != nil {
			return "", fmt.Errorf("check channels of call: %w", err)
		}
		if live != int64(len(channels)) {
			return openapi.WorkflowRunFailureInvalidInput, nil
		}
	}
	return "", nil
}
