import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Avatar } from "@/components/account/avatar";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { BotBadge } from "@/components/members/bot-badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  ICON_INPUT_MAX_LENGTH,
  LIMITS,
  WORKFLOW_DESCRIPTION_INPUT_MAX_LENGTH,
  WORKFLOW_NAME_INPUT_MAX_LENGTH,
} from "@/constants/limits";
import { TRIGGER_KINDS } from "@/constants/workflows";
import type { FieldErrorCode } from "@/lib/api/errors";
import { formatDue, timeZoneName } from "@/lib/format";
import { layerStore } from "@/lib/layers";
import { codeReader } from "@/lib/markdown-syntax";
import { memberLabel } from "@/lib/members";
import { canMentionChannel } from "@/lib/permissions";
import { sameValue } from "@/lib/record-form";
import { hasFormulas } from "@/lib/spaces";
import { timeZoneOptions } from "@/lib/wallclock";
import { focusGap } from "@/lib/workflow-files";
import { allSteps, hasMessage, newTrigger, problemAt, scheduleNote, withMentionChannel } from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Space, Workflow, WorkflowStep, WorkflowTrigger } from "@/types";
import { StepList } from "./step-list";
import { TriggerFields } from "./trigger-fields";
import { useStepNames } from "./use-step-names";
import type { WorkflowEditor } from "./use-workflow-editor";

interface WorkflowFormProps {
  space: Space;
  workflow: Workflow;
  editor: WorkflowEditor;
}

// What a workflow is, what starts it and its steps, saved as one record with the version that was read.
export function WorkflowForm({ space, workflow, editor }: WorkflowFormProps) {
  const messages = useMessages();
  const texts = messages.workflows.editor;
  const { form, problems } = editor;
  const draft = form.draft;
  const zones = useMemo(() => timeZoneOptions(Intl.supportedValuesOf("timeZone"), draft.timeZone), [draft.timeZone]);
  const names = useStepNames(space, draft.steps);
  // Only who may address everybody in a channel lets a workflow do it; leaving it set needs no right (3.25).
  const mayMention = canMentionChannel(space, "public");
  const fieldText = (code: FieldErrorCode | null, max: number) =>
    code === null ? null : code === "too_long" ? texts.about.tooLong({ max }) : messages.fieldErrors[code];
  const nameError = problemAt(problems, "name");
  const emojiError = problemAt(problems, "emoji");
  const descriptionError = problemAt(problems, "description");
  const timeZoneError = problemAt(problems, "timeZone");
  const triggerError = problemAt(problems, "trigger.kind");
  const stepsError = problemAt(problems, "steps");
  const draftOnly = workflow.state === "draft";
  // Every list of the tree changes through the whole tree: "Move to …" takes a step from one list into another.
  const changeSteps = (edit: (steps: readonly WorkflowStep[]) => WorkflowStep[]) =>
    form.change((current) => ({ ...current, steps: edit(current.steps) }));
  const [moved, setMoved] = useState<string | null>(null);
  const zoneField = useRef<HTMLSelectElement>(null);
  const stepsRegion = useRef<HTMLDivElement>(null);
  // The first place a draft from a file, a copy or a template still needs takes focus once the dialog that created it
  // has closed: while one is open, its focus trap would take focus back.
  const [firstGap] = useState(() => editor.arrival?.open[0]?.field ?? null);
  const layered = useStore(layerStore, (state) => state.layers.length > 0);
  const gapFocused = useRef(false);
  useEffect(() => {
    const region = stepsRegion.current;
    if (firstGap === null || layered || gapFocused.current || region === null) {
      return;
    }
    // After the dialog that just closed has put focus where it puts it.
    const timer = window.setTimeout(() => {
      gapFocused.current = true;
      focusGap(region, firstGap);
    });
    return () => window.clearTimeout(timer);
  }, [firstGap, layered]);

  return (
    <form
      onSubmit={editor.submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="workflow-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      {/* `min-w-0`: a fieldset is as wide as its widest control by default, here the list of time zones. While publishing,
          the steps stay as they were sent: the server names a step's errors by its place. */}
      <fieldset disabled={editor.saving || editor.publishing} className="flex min-w-0 flex-col gap-12">
        <Section title={texts.about.title} testId="workflow-about">
          <FormField
            label={texts.about.name}
            error={fieldText(nameError, LIMITS.workflowNameLength)}
            errorCode={nameError}
            testId="workflow-name"
          >
            {(control) => (
              <Input
                {...control}
                value={draft.name}
                onChange={(event) => form.setField("name", event.target.value)}
                maxLength={WORKFLOW_NAME_INPUT_MAX_LENGTH}
                autoComplete="off"
                className="max-w-sm"
                data-testid="workflow-name"
              />
            )}
          </FormField>
          <FormField
            label={texts.about.emoji}
            note={messages.common.optional}
            hint={texts.about.emojiHint}
            error={emojiError === null ? null : texts.about.emojiInvalid}
            errorCode={emojiError}
            testId="workflow-emoji"
          >
            {(control) => (
              <Input
                {...control}
                value={draft.emoji}
                onChange={(event) => form.setField("emoji", event.target.value)}
                maxLength={ICON_INPUT_MAX_LENGTH}
                autoComplete="off"
                className="w-24"
                data-testid="workflow-emoji"
              />
            )}
          </FormField>
          <FormField
            label={texts.about.description}
            note={messages.common.optional}
            hint={texts.about.descriptionHint}
            error={fieldText(descriptionError, LIMITS.workflowDescriptionLength)}
            errorCode={descriptionError}
            testId="workflow-description"
          >
            {(control) => (
              <Textarea
                {...control}
                value={draft.description}
                onChange={(event) => form.setField("description", event.target.value)}
                maxLength={WORKFLOW_DESCRIPTION_INPUT_MAX_LENGTH}
                rows={3}
                data-testid="workflow-description"
              />
            )}
          </FormField>
          <FormField
            label={texts.about.timeZone}
            hint={texts.about.timeZoneHint}
            error={timeZoneError === null ? null : messages.fieldErrors[timeZoneError]}
            errorCode={timeZoneError}
            testId="workflow-time-zone"
          >
            {(control) => (
              <div className="max-w-sm">
                <NativeSelect
                  {...control}
                  ref={zoneField}
                  value={draft.timeZone}
                  onChange={(event) => form.setField("timeZone", event.target.value)}
                  data-testid="workflow-time-zone"
                >
                  {zones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
          </FormField>
          <div className="flex flex-col gap-2">
            <p className="text-label">{texts.about.bot}</p>
            <p className="flex items-center gap-2" data-testid="workflow-bot" data-bot-id={workflow.bot.id}>
              <Avatar id={workflow.bot.id} name={workflow.bot.name} src={workflow.bot.avatarUrl} size="sm" />
              <span className="truncate text-label">{memberLabel(workflow.bot, messages.members.deletedAccount)}</span>
              <BotBadge kind="bot" />
            </p>
            <p className="text-caption text-muted">
              {workflow.bot.status === "removed" ? messages.workflows.reason.bot_gone : texts.about.botHint}
            </p>
          </div>
          {mayMention && (
            <ul className="rounded-surface border border-border">
              <SettingSwitch
                label={texts.about.mentionChannel}
                hint={texts.about.mentionChannelHint}
                checked={draft.mentionChannel}
                onCheckedChange={(checked) =>
                  form.change((current) => withMentionChannel(current, checked, codeReader(hasFormulas(space))))
                }
                testId="workflow-mention-channel"
              />
            </ul>
          )}
        </Section>
        <Section title={texts.trigger.title} testId="workflow-trigger">
          <FormField
            label={texts.trigger.label}
            hint={
              draftOnly
                ? texts.trigger.hint[draft.trigger.kind]
                : `${texts.trigger.hint[draft.trigger.kind]} ${texts.trigger.locked}`
            }
            error={triggerError === null ? null : messages.fieldErrors[triggerError]}
            errorCode={triggerError}
            testId="workflow-trigger-kind"
          >
            {(control) => (
              <div className="max-w-sm">
                <NativeSelect
                  {...control}
                  value={draft.trigger.kind}
                  disabled={!draftOnly}
                  onChange={(event) => {
                    const kind = TRIGGER_KINDS.find((candidate) => candidate === event.target.value);
                    if (kind !== undefined) {
                      form.setField("trigger", newTrigger(kind));
                    }
                  }}
                  data-testid="workflow-trigger-kind"
                >
                  {TRIGGER_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {messages.workflows.trigger[kind]}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
          </FormField>
          <TriggerFields
            trigger={draft.trigger}
            problems={problems}
            onChange={(trigger) => form.setField("trigger", trigger)}
            timeZone={draft.timeZone}
            onShowTimeZone={() => {
              zoneField.current?.scrollIntoView({ block: "center" });
              zoneField.current?.focus();
            }}
          />
          {draft.trigger.kind === "schedule" && (
            <ScheduleNoteLine
              workflow={workflow}
              trigger={draft.trigger}
              unsaved={!sameValue(draft.trigger, workflow.trigger) || draft.timeZone !== workflow.timeZone}
            />
          )}
          {hasMessage(draft.trigger.kind) && (
            <Notice tone="info" testId="workflow-reads-messages">
              {texts.trigger.readsMessages}
            </Notice>
          )}
        </Section>
        <Section
          title={texts.steps.title}
          description={texts.steps.text({ max: LIMITS.stepsPerWorkflow })}
          testId="workflow-steps"
        >
          <div ref={stepsRegion} className="contents">
            {stepsError !== null && (
              <p
                role="alert"
                className="text-caption text-danger"
                data-testid="workflow-steps-error"
                data-code={stepsError}
              >
                {stepsError !== "too_long"
                  ? texts.steps.empty
                  : allSteps(draft.steps).length > LIMITS.stepsPerWorkflow
                    ? texts.steps.limitReached({ max: LIMITS.stepsPerWorkflow })
                    : texts.steps.requestsFull({ max: LIMITS.webRequestStepsPerWorkflow })}
              </p>
            )}
            <StepList
              steps={draft.steps}
              path="steps"
              level={0}
              onChange={changeSteps}
              context={{
                space,
                trigger: draft.trigger,
                root: draft.steps,
                problems,
                names,
                total: allSteps(draft.steps).length,
                mentionChannel: draft.mentionChannel,
                change: changeSteps,
                moved,
                setMoved,
                gaps: editor.arrival?.open ?? [],
              }}
            />
          </div>
        </Section>
      </fieldset>
      <div className="flex flex-col gap-4">
        {/* The conflict shows after the click on "Save"; the notice therefore sits there. */}
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {editor.invalid && (
          <Notice tone="warning" role="alert" testId="workflow-invalid">
            {texts.invalid}
          </Notice>
        )}
        {editor.saveError !== null && (
          <ErrorNote
            error={editor.saveError}
            testId="workflow-save-error"
            overrides={{ posting_restricted: texts.postingRestricted }}
          />
        )}
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton
            busy={editor.saving}
            disabled={!form.dirty || form.outdated}
            label={texts.save}
            busyLabel={texts.saving}
            data-testid="workflow-save"
          />
          {form.dirty && (
            <p role="status" className="text-caption text-muted" data-testid="workflow-unsaved">
              {workflow.state === "published" ? texts.unsaved : texts.unsavedPublish}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}

// Below the schedule: when the saved workflow runs next, in the reader's own time zone, when the time of a published
// "once" was, that a draft runs once it is published, also before the schedule is saved, or that the schedule stopped. A published workflow shows
// what is saved: another schedule or time zone counts only once it is saved, and a line says so.
function ScheduleNoteLine({
  workflow,
  trigger,
  unsaved,
}: {
  workflow: Workflow;
  trigger: WorkflowTrigger;
  unsaved: boolean;
}) {
  const texts = useMessages().workflows.editor.trigger;
  const locale = useLocale();
  const note = scheduleNote(workflow.state === "draft" ? { ...workflow, trigger } : workflow);
  if (note === null) {
    return null;
  }
  const now = new Date();
  return (
    <div className="flex flex-col gap-1" data-testid="workflow-schedule-note" data-kind={note.kind}>
      <p role="status" className="text-label" data-at={"at" in note ? note.at : undefined}>
        {note.kind === "next"
          ? texts.nextRun({ when: formatDue(locale, note.at, now), zone: timeZoneName() })
          : note.kind === "ran"
            ? texts.ran({ when: formatDue(locale, note.at, now) })
            : note.kind === "stopped"
              ? texts.stopped
              : texts.draft}
      </p>
      {unsaved && workflow.state === "published" && (
        <p className="text-caption text-muted" data-testid="workflow-schedule-unsaved">
          {texts.unsaved}
        </p>
      )}
    </div>
  );
}
