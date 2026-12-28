import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BOT_DESCRIPTION_INPUT_MAX_LENGTH, BOT_NAME_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { useBotForm } from "./use-bot-form";

// Name and description of a bot: a new one without `bot`. It lives only while its dialog is open.
export function BotForm({ space, bot }: { space: Space; bot: Bot | null }) {
  const messages = useMessages();
  const texts = messages.integrations;
  const { form, ...flow } = useBotForm(space, bot);
  const error = (code: typeof flow.nameError, max: number) =>
    code === null ? null : code === "too_long" ? texts.form.tooLong({ max }) : messages.fieldErrors[code];
  return (
    <form onSubmit={flow.submit} noValidate className="flex flex-col gap-6" data-testid="bot-form">
      <fieldset disabled={flow.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.form.name}
          error={error(flow.nameError, LIMITS.botNameLength)}
          errorCode={flow.nameError}
          testId="bot-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.name}
              onChange={(event) => form.setField("name", event.target.value)}
              maxLength={BOT_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="bot-name-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.form.description}
          note={messages.common.optional}
          hint={texts.form.descriptionHint}
          error={error(flow.descriptionError, LIMITS.botDescriptionLength)}
          errorCode={flow.descriptionError}
          testId="bot-description-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.description}
              onChange={(event) => form.setField("description", event.target.value)}
              maxLength={BOT_DESCRIPTION_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="bot-description-input"
            />
          )}
        </FormField>
      </fieldset>
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {flow.error !== null && (
        <ErrorNote
          error={flow.error}
          testId="bot-form-error"
          overrides={{ limit_reached: texts.create.limitReached({ max: LIMITS.botsPerSpace }) }}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={flow.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={flow.busy}
          disabled={form.outdated || (bot !== null && !form.dirty)}
          label={bot === null ? texts.form.create : texts.form.save}
          busyLabel={bot === null ? texts.form.creating : texts.form.saving}
          data-testid="bot-form-submit"
        />
      </DialogFooter>
    </form>
  );
}
