import { useInfiniteQuery } from "@tanstack/react-query";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { BOT_NAME_INPUT_MAX_LENGTH, LIMITS, WORKFLOW_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { botQueries } from "@/lib/queries/bots";
import { NEW_BOT } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useCreateWorkflowForm } from "./use-create-workflow-form";

// The name of a new workflow and the bot it acts as: a new one, or one of the Space's bots.
export function CreateWorkflowForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.workflows.form;
  const form = useCreateWorkflowForm(space);
  const bots = useInfiniteQuery(botQueries.list(space.id));
  const existing = bots.data?.pages.flatMap((page) => page.items) ?? [];
  const fieldError = (code: FieldErrorCode | null, max: number) =>
    code === null ? null : code === "too_long" ? texts.tooLong(max) : messages.fieldErrors[code];

  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="create-workflow-form">
      <fieldset disabled={form.busy} className="flex min-w-0 flex-col gap-4">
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
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-workflow-error"
          overrides={{ limit_reached: texts.limitReached(LIMITS.workflowsPerSpace, LIMITS.botsPerSpace) }}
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
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="create-workflow-submit"
        />
      </DialogFooter>
    </form>
  );
}
