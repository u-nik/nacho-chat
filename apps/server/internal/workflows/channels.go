package workflows

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/audit"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/db/dbgen"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
)

// A workflow runs in the channels it is switched on in (docs/specification.md 3.25). Whoever may manage bots
// switches it on in a channel they see and may add others to, because its bot joins the channel; every person in
// a channel sees what is switched on there. An activation of a workflow that starts from a webhook has an address,
// shown once when it is made and when the activation gets a new one; the database keeps the hash of its secret.

// activation is what the queries for one activation and for those of a workflow have in common.
type activation struct {
	ID             uuid.UUID
	ConversationID uuid.UUID
	ActivatedBy    uuid.UUID
	ActivatedAt    time.Time
	ChannelOpen    bool
	BotInChannel   bool
	HasAddress     bool
}

// activations shows the activations of a workflow with who switched it on and whether it runs there. off says that
// the installation keeps the workflow from running (switchedOff).
func activations(ctx context.Context, scope *tenant.Scope, workflow stored, off bool, rows []activation) ([]openapi.WorkflowChannel, error) {
	shown := make([]openapi.WorkflowChannel, 0, len(rows))
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ActivatedBy)
	}
	refs, err := chat.MemberRefs(ctx, scope, ids)
	if err != nil {
		return nil, err
	}
	newer := needsNewer(workflow.row) != nil
	for _, row := range rows {
		shown = append(shown, openapi.WorkflowChannel{
			Id:             row.ID,
			ConversationId: row.ConversationID,
			ActivatedBy:    refs[row.ActivatedBy],
			ActivatedAt:    row.ActivatedAt,
			InactiveReason: inactiveInChannel(workflow.row.State, workflow.botActive, newer, off, row.ChannelOpen, row.BotInChannel),
			HasAddress:     row.HasAddress,
		})
	}
	return shown, nil
}

// ListChannels returns the channels a workflow is switched on in, as far as the acting member sees them, and how
// many more there are in private channels they do not belong to.
func (s *Service) ListChannels(ctx context.Context, who tenant.Principal, spaceID, workflowID uuid.UUID) (openapi.WorkflowChannelList, error) {
	var list openapi.WorkflowChannelList
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.WorkflowChannelList{Items: []openapi.WorkflowChannel{}}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		workflow, err := load(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		rows, err := scope.Queries.ListActivationsOfWorkflow(ctx, dbgen.ListActivationsOfWorkflowParams{
			SpaceID: spaceID, WorkflowID: workflowID, MemberID: scope.Member.ID,
		})
		if err != nil {
			return fmt.Errorf("list channels of workflow: %w", err)
		}
		var seen []activation
		for _, row := range rows {
			if !row.Visible {
				list.HiddenCount++
				continue
			}
			seen = append(seen, activation{
				ID: row.ID, ConversationID: row.ConversationID, ActivatedBy: row.ActivatedBy, ActivatedAt: row.ActivatedAt,
				ChannelOpen: row.ChannelOpen, BotInChannel: row.BotInChannel, HasAddress: row.HasAddress,
			})
		}
		list.Items, err = activations(ctx, scope, workflow, s.switchedOff(workflow.row.Steps), seen)
		return err
	})
	return list, err
}

// showActivation returns the activation of a workflow in a channel; ok is false if it is not switched on there.
func (s *Service) showActivation(ctx context.Context, scope *tenant.Scope, workflow stored, conversationID uuid.UUID) (view openapi.WorkflowChannel, ok bool, err error) {
	row, err := scope.Queries.GetWorkflowChannel(ctx, dbgen.GetWorkflowChannelParams{
		SpaceID: scope.Space.ID, WorkflowID: workflow.row.ID, ConversationID: conversationID,
	})
	if isNoRows(err) {
		return view, false, nil
	}
	if err != nil {
		return view, false, fmt.Errorf("load activation of workflow: %w", err)
	}
	shown, err := activations(ctx, scope, workflow, s.switchedOff(workflow.row.Steps), []activation{activation(row)})
	if err != nil {
		return view, false, err
	}
	return shown[0], true, nil
}

// Activate switches a workflow on in a channel and lets its bot into the channel. Switching on what is switched on
// changes nothing. For a workflow that starts from a webhook the activation gets an address, which the answer carries
// and nothing else does.
func (s *Service) Activate(ctx context.Context, who tenant.Principal, spaceID, workflowID, conversationID uuid.UUID) (openapi.WorkflowChannel, error) {
	activationID, err := uuid.NewV7()
	if err != nil {
		return openapi.WorkflowChannel{}, err
	}
	var view openapi.WorkflowChannel
	err = s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space, the channel, then the workflow (AGENTS.md): the bot joins the channel.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		channel, err := chat.LockBotChannel(ctx, scope, conversationID)
		if err != nil {
			return err
		}
		if _, err := lockWorkflow(ctx, scope, workflowID); err != nil {
			return err
		}
		workflow, err := load(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		existing, found, err := s.showActivation(ctx, scope, workflow, conversationID)
		if err != nil || found {
			view = existing
			return err
		}
		if err := channel.Open(); err != nil {
			return err
		}
		// Switched on there, it posts there without a further question (sendStep).
		if err := chat.CheckPosting(ctx, scope, conversationID); err != nil {
			return err
		}
		// A bot that was removed joins no channel: the workflow runs nowhere any more.
		if !workflow.botActive {
			return apierror.WorkflowInactive(apierror.CodeWorkflowBotGone)
		}
		if workflow.channelCount >= MaxChannelsPerWorkflow {
			return apierror.LimitReached("a workflow is switched on in at most 25 channels")
		}
		count, err := scope.Queries.CountWorkflowsOfChannel(ctx, dbgen.CountWorkflowsOfChannelParams{SpaceID: spaceID, ConversationID: conversationID})
		if err != nil {
			return fmt.Errorf("count workflows of channel: %w", err)
		}
		if count >= MaxWorkflowsPerChannel {
			return apierror.LimitReached("a channel has at most 20 workflows")
		}
		if err := s.channels.LetBotIn(ctx, scope, channel, workflow.row.MemberID); err != nil {
			return err
		}
		// Also for a trigger only a later release knows: that one says whether it has an address.
		kind, err := triggerOf(workflow.row.Trigger)
		if err != nil {
			return err
		}
		created := dbgen.CreateWorkflowChannelParams{
			SpaceID: spaceID, ID: activationID, WorkflowID: workflowID, ConversationID: conversationID, ActivatedBy: scope.Member.ID,
		}
		address := ""
		if kind == triggerWebhook {
			var value string
			value, created.SecretHash = secret.NewToken()
			address = s.public.WorkflowHook(activationID.String(), value)
		}
		if err := scope.Queries.CreateWorkflowChannel(ctx, created); err != nil {
			return fmt.Errorf("switch workflow on: %w", err)
		}
		if err := recordActivation(ctx, scope, audit.WorkflowActivated, workflowID, conversationID, address != ""); err != nil {
			return err
		}
		workflowsChanged(scope.Outbox, spaceID, conversationID)
		view, _, err = s.showActivation(ctx, scope, workflow, conversationID)
		if address != "" {
			view.Url = &address
		}
		return err
	})
	return view, err
}

// Readdress gives the activation of a workflow that starts from a webhook a new address with a new secret; the
// previous one no longer starts it. An activation switched on while the workflow had another trigger gets its first
// address so. The new address is in the answer and nowhere else.
func (s *Service) Readdress(ctx context.Context, who tenant.Principal, spaceID, workflowID, conversationID uuid.UUID) (openapi.WorkflowChannel, error) {
	value, hash := secret.NewToken()
	var view openapi.WorkflowChannel
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		// The space, then the workflow, as switching off locks them: a call of the old address waits for this, or
		// this for the call, which then started its run with the old address.
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if err := chat.CheckVisible(ctx, scope, conversationID); err != nil {
			return err
		}
		row, err := lockWorkflow(ctx, scope, workflowID)
		if err != nil {
			return err
		}
		workflow, err := load(ctx, scope, row.ID)
		if err != nil {
			return err
		}
		if _, found, err := s.showActivation(ctx, scope, workflow, conversationID); err != nil {
			return err
		} else if !found {
			return apierror.NotFound()
		}
		if kind, err := triggerOf(row.Trigger); err != nil {
			return err
		} else if kind != triggerWebhook {
			return apierror.InvalidRequest("only a workflow that starts from a webhook has an address")
		}
		// Whoever gets the new address starts the workflow with it, which posts in the channel.
		if err := chat.CheckPosting(ctx, scope, conversationID); err != nil {
			return err
		}
		err = scope.Queries.SetWorkflowChannelAddress(ctx, dbgen.SetWorkflowChannelAddressParams{
			SpaceID: spaceID, WorkflowID: workflowID, ConversationID: conversationID, SecretHash: hash,
		})
		if err != nil {
			return fmt.Errorf("give activation a new address: %w", err)
		}
		if err := recordActivation(ctx, scope, audit.WorkflowAddressReissued, workflowID, conversationID, false); err != nil {
			return err
		}
		var found bool
		if view, found, err = s.showActivation(ctx, scope, workflow, conversationID); err != nil {
			return err
		} else if !found {
			return fmt.Errorf("activation of workflow %s went while it was locked", workflowID)
		}
		activationID := view.Id.String()
		address := s.public.WorkflowHook(activationID, value)
		view.Url = &address
		return nil
	})
	return view, err
}

// recordActivation notes in the audit log that a workflow was switched on or off in a channel, or given a new address
// there, with the channel as the target. addressed says that switching on created an address; no entry holds one.
func recordActivation(ctx context.Context, scope *tenant.Scope, action string, workflowID, conversationID uuid.UUID, addressed bool) error {
	data := map[string]any{"workflow": workflowID.String()}
	if addressed {
		data["address"] = true
	}
	return audit.Record(ctx, scope.Queries, scope.Space.ID, audit.Event{
		Action: action, Actor: scope.Member.ID, TargetType: audit.TargetConversation, Target: conversationID, Data: data,
	})
}

// Deactivate switches a workflow off in a channel the acting member sees. Its bot stays in the channel, and a run
// that is under way there goes on. Switching off what is not switched on is no error.
func (s *Service) Deactivate(ctx context.Context, who tenant.Principal, spaceID, workflowID, conversationID uuid.UUID) error {
	return s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		if err := scope.Lock(ctx); err != nil {
			return err
		}
		if err := spaces.MayManageBots(scope); err != nil {
			return err
		}
		if err := chat.CheckVisible(ctx, scope, conversationID); err != nil {
			return err
		}
		if _, err := lockWorkflow(ctx, scope, workflowID); err != nil {
			return err
		}
		removed, err := scope.Queries.DeleteWorkflowChannel(ctx, dbgen.DeleteWorkflowChannelParams{
			SpaceID: spaceID, WorkflowID: workflowID, ConversationID: conversationID,
		})
		if err != nil {
			return fmt.Errorf("switch workflow off: %w", err)
		}
		if removed == 0 {
			return nil
		}
		if err := recordActivation(ctx, scope, audit.WorkflowDeactivated, workflowID, conversationID, false); err != nil {
			return err
		}
		workflowsChanged(scope.Outbox, spaceID, conversationID)
		return nil
	})
}

// ListOfChannel returns the published workflows that are switched on in a channel, by name, for every person in
// it, whether each can be started by hand now, and which hosts each calls and whether it sends the text of messages
// out. A direct message has none. A guest sees none of what the space has built for itself, in their own channel
// either (docs/specification.md 3.3).
func (s *Service) ListOfChannel(ctx context.Context, who tenant.Principal, spaceID, conversationID uuid.UUID) (openapi.ChannelWorkflowList, error) {
	var list openapi.ChannelWorkflowList
	err := s.tenants.InSpace(ctx, who, spaceID, tenant.Live, func(scope *tenant.Scope) error {
		list = openapi.ChannelWorkflowList{Items: []openapi.ChannelWorkflow{}}
		if !scope.Member.SeesWholeSpace() {
			return apierror.Forbidden()
		}
		channel, open, err := chat.Readable(ctx, scope, conversationID)
		if err != nil || !channel {
			return err
		}
		rows, err := scope.Queries.ListWorkflowsOfChannel(ctx, dbgen.ListWorkflowsOfChannelParams{SpaceID: spaceID, ConversationID: conversationID})
		if err != nil {
			return fmt.Errorf("list workflows of channel: %w", err)
		}
		for _, row := range rows {
			requests := requestsOf(row.Steps)
			view := openapi.ChannelWorkflow{
				Id: row.ID, Name: row.Name, Emoji: row.Emoji, Description: row.Description,
				Hosts: hostsCalled(requests), SendsMessageText: sendsMessageText(requests),
			}
			if err := view.Trigger.UnmarshalJSON(row.Trigger); err != nil {
				return fmt.Errorf("read trigger of workflow: %w", err)
			}
			kind, err := view.Trigger.Discriminator()
			if err != nil {
				return fmt.Errorf("read trigger of workflow: %w", err)
			}
			_, unknown := readStored(row.Trigger, row.Steps)
			view.Startable = kind == triggerManual && open && row.BotActive && row.BotInChannel && unknown == nil && !s.switchedOff(row.Steps)
			if kind == triggerManual {
				view.Form = startForm(row.Steps)
			}
			list.Items = append(list.Items, view)
		}
		return nil
	})
	return list, err
}

// startForm returns the form a workflow that starts by hand opens when a person starts it: its first step, if that is
// a form. nil for one that starts without, and for steps only a later release reads.
func startForm(stored []byte) *openapi.Form {
	steps, err := storedSteps(stored)
	if err != nil || len(steps) == 0 {
		return nil
	}
	if kind, err := steps[0].Discriminator(); err != nil || kind != stepForm {
		return nil
	}
	form, err := steps[0].AsWorkflowStepForm()
	if err != nil {
		return nil
	}
	view := formView(form)
	return &view
}

// formView is the form of a step as the person who fills it in sees it.
func formView(form openapi.WorkflowStepForm) openapi.Form {
	view := openapi.Form{Fields: []openapi.FormField{}}
	if form.Title != nil {
		view.Title = *form.Title
	}
	if form.Intro != nil {
		view.Intro = *form.Intro
	}
	if form.Fields != nil {
		view.Fields = *form.Fields
	}
	return view
}
