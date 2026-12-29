import { useInfiniteQuery } from "@tanstack/react-query";
import { FileUp, LayoutTemplate, SquarePlus } from "lucide-react";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { BOT_NAME_INPUT_MAX_LENGTH, LIMITS, WORKFLOW_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { canMentionChannel } from "@/lib/permissions";
import { botQueries } from "@/lib/queries/bots";
import type { CreateWay } from "@/lib/workflow-files";
import { NEW_BOT } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { TemplateCards } from "./template-cards";
import { useCreateWorkflowForm } from "./use-create-workflow-form";
import { refusalText, WorkflowFileField } from "./workflow-file-field";

const WAYS: readonly { way: CreateWay; Icon: typeof SquarePlus }[] = [
  { way: "empty", Icon: SquarePlus },
  { way: "template", Icon: LayoutTemplate },
  { way: "file", Icon: FileUp },
];

interface CreateWorkflowFormProps {
  space: Space;
  // "Duplicate": the workflow the new one copies, and the name proposed for the copy; nothing else to choose then.
  copyOf?: Workflow;
  copyName?: string;
}

// What a new workflow starts from (nothing, a template, a file), its name and the bot it acts as: a new one, or one of
// the Space's bots. Duplicating a workflow asks only for the name and the bot.
export function CreateWorkflowForm({ space, copyOf, copyName }: CreateWorkflowFormProps) {
  const messages = useMessages();
  const texts = messages.workflows.form;
  const form = useCreateWorkflowForm(space, copyOf, copyName);
  const bots = useInfiniteQuery(botQueries.list(space.id));
  const existing = bots.data?.pages.flatMap((page) => page.items) ?? [];
  const fieldError = (code: FieldErrorCode | null, max: number) =>
    code === null ? null : code === "too_long" ? texts.tooLong({ max }) : messages.fieldErrors[code];

  return (
    <form
      onSubmit={form.submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="create-workflow-form"
      data-way={copyOf === undefined ? form.way : "copy"}
    >
      <fieldset disabled={form.busy} className="flex min-w-0 flex-col gap-4">
        {copyOf === undefined && (
          <fieldset className="flex min-w-0 flex-col gap-2" data-testid="workflow-ways">
            <legend className="pb-1 text-label">{texts.way}</legend>
            <div className="flex flex-wrap gap-2">
              {WAYS.map(({ way, Icon }) => (
                <Button
                  key={way}
                  variant="secondary"
                  size="sm"
                  aria-pressed={form.way === way}
                  className="aria-pressed:border-control aria-pressed:bg-surface-raised"
                  onClick={() => form.setWay(way)}
                  data-testid="workflow-way"
                  data-way={way}
                >
                  <Icon aria-hidden="true" />
                  {texts.ways[way]}
                </Button>
              ))}
            </div>
          </fieldset>
        )}
        {copyOf === undefined && form.way === "template" && (
          <TemplateCards
            space={space}
            chosen={form.template}
            onChoose={form.chooseTemplate}
            error={
              form.refusal !== null
                ? refusalText(texts.refused, form.refusal)
                : form.templateMissing
                  ? texts.chooseTemplate
                  : null
            }
          />
        )}
        {copyOf === undefined && form.way === "file" && (
          <WorkflowFileField
            file={form.file}
            onChoose={form.chooseFile}
            missing={form.fileMissing}
            refusal={form.refusal}
            disabled={form.busy}
          />
        )}
        <FormField
          label={texts.name}
          hint={texts.nameHint}
          error={fieldError(form.nameError, LIMITS.workflowNameLength)}
          errorCode={form.nameError}
          testId="workflow-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.name}
              onChange={(event) => form.setField("name", event.target.value)}
              maxLength={WORKFLOW_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-autofocus
              data-testid="workflow-name-input"
            />
          )}
        </FormField>
        <FormField label={texts.bot} hint={texts.botHint}>
          {(control) => (
            <NativeSelect
              {...control}
              value={form.draft.botId}
              onChange={(event) => form.setField("botId", event.target.value)}
              data-testid="workflow-bot"
            >
              <option value={NEW_BOT}>{texts.newBot}</option>
              {/* The original's bot of a copy, before the list of bots has it: the choice shows as it stands. */}
              {copyOf !== undefined &&
                form.draft.botId === copyOf.bot.id &&
                !existing.some((bot) => bot.id === copyOf.bot.id) && (
                  <option value={copyOf.bot.id}>{copyOf.bot.name}</option>
                )}
              {existing.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {bots.isPending && (
          <p role="status" className="text-caption text-muted" data-testid="workflow-bots-pending">
            {messages.loading}
          </p>
        )}
        {bots.isError && (
          <div className="flex flex-col items-start gap-2">
            <ErrorNote error={bots.error} testId="workflow-bots-error" />
            <Button variant="secondary" size="sm" onClick={() => void bots.refetch()} data-testid="workflow-bots-retry">
              {messages.errorView.retry}
            </Button>
          </div>
        )}
        {bots.hasNextPage && (
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={bots.isFetchingNextPage}
              onClick={() => void bots.fetchNextPage()}
              data-testid="workflow-bots-more"
            >
              {bots.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
            </Button>
          </div>
        )}
        {form.draft.botId === NEW_BOT && (
          <FormField
            label={texts.botName}
            error={fieldError(form.botNameError, LIMITS.botNameLength)}
            errorCode={form.botNameError}
            testId="workflow-bot-name-input"
          >
            {(control) => (
              <Input
                {...control}
                value={form.draft.botName}
                onChange={(event) => form.setField("botName", event.target.value)}
                maxLength={BOT_NAME_INPUT_MAX_LENGTH}
                autoComplete="off"
                data-testid="workflow-bot-name-input"
              />
            )}
          </FormField>
        )}
      </fieldset>
      {copyOf?.mentionChannel === true && !canMentionChannel(space, "public") && (
        <p className="text-caption text-muted" data-testid="duplicate-workflow-no-mention-channel">
          {messages.workflows.duplicate.noMentionChannel}
        </p>
      )}
      {copyOf !== undefined && form.refusal !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="create-workflow-refused">
          {refusalText(texts.refused, form.refusal)}
        </p>
      )}
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-workflow-error"
          overrides={{
            limit_reached: texts.limitReached({ workflows: LIMITS.workflowsPerSpace, bots: LIMITS.botsPerSpace }),
          }}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={copyOf === undefined ? texts.submit : messages.workflows.duplicate.submit}
          busyLabel={texts.submitting}
          data-testid="create-workflow-submit"
        />
      </DialogFooter>
    </form>
  );
}
