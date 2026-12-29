import { useInfiniteQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { BOT_NAME_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { canMentionChannel } from "@/lib/permissions";
import { botQueries } from "@/lib/queries/bots";
import { NEW_BOT } from "@/lib/webhooks";
import { useMessages } from "@/messages";
import type { Conversation, CreatedIncomingWebhook, Space } from "@/types";
import { useWebhookForm } from "./use-webhook-form";

interface WebhookFormProps {
  space: Space;
  conversation: Conversation;
  onCreated: (created: CreatedIncomingWebhook) => void;
  onBack: () => void;
}

// The bot a new webhook posts as, a new one or an existing one, and whether it may address everybody at once.
export function WebhookForm({ space, conversation, onCreated, onBack }: WebhookFormProps) {
  const messages = useMessages();
  const texts = messages.webhooks.form;
  const form = useWebhookForm(space, conversation, onCreated);
  const bots = useInfiniteQuery(botQueries.list(space.id));
  const botId = useId();
  const mentionId = useId();
  useFormDialogGuard({ dirty: form.dirty, busy: form.busy });
  // Only who may address everybody at once lets a webhook do it.
  const mayMention = canMentionChannel(space, conversation.kind);
  const existing = bots.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <form onSubmit={form.submit} noValidate className="flex flex-1 flex-col gap-6" data-testid="webhook-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor={botId}>{texts.bot}</Label>
          <NativeSelect
            id={botId}
            value={form.draft.botId}
            onChange={(event) => form.setField("botId", event.target.value)}
            aria-describedby={`${botId}-hint`}
            data-testid="webhook-bot"
          >
            <option value={NEW_BOT}>{texts.newBot}</option>
            {existing.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
          </NativeSelect>
          <p id={`${botId}-hint`} className="text-caption text-muted">
            {texts.chooseHint}
          </p>
          {bots.isError && <ErrorNote error={bots.error} testId="webhook-bots-error" />}
          {bots.hasNextPage && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={bots.isFetchingNextPage}
                onClick={() => void bots.fetchNextPage()}
                data-testid="webhook-bots-more"
              >
                {bots.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
              </Button>
            </div>
          )}
        </div>
        {form.draft.botId === NEW_BOT && (
          <FormField
            label={texts.name}
            hint={texts.nameHint}
            error={
              form.nameError === null
                ? null
                : form.nameError === "too_long"
                  ? messages.integrations.form.tooLong({ max: LIMITS.botNameLength })
                  : messages.fieldErrors[form.nameError]
            }
            errorCode={form.nameError}
            testId="webhook-name-input"
          >
            {(control) => (
              <Input
                {...control}
                value={form.draft.name}
                onChange={(event) => form.setField("name", event.target.value)}
                maxLength={BOT_NAME_INPUT_MAX_LENGTH}
                autoComplete="off"
                data-autofocus
                data-testid="webhook-name-input"
              />
            )}
          </FormField>
        )}
        {mayMention && (
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor={mentionId}>{texts.mentionChannel}</Label>
              <p id={`${mentionId}-hint`} className="text-caption text-muted">
                {texts.mentionChannelHint}
              </p>
            </div>
            <Switch
              id={mentionId}
              aria-describedby={`${mentionId}-hint`}
              checked={form.draft.mentionChannel}
              onCheckedChange={(checked) => form.setField("mentionChannel", checked)}
              data-testid="webhook-mention-channel"
            />
          </div>
        )}
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="webhook-form-error"
          overrides={{
            limit_reached: texts.limitReached({ webhooks: LIMITS.webhooksPerChannel, bots: LIMITS.botsPerSpace }),
          }}
        />
      )}
      <DialogFooter>
        <Button variant="secondary" disabled={form.busy} onClick={onBack} data-testid="webhook-form-back">
          {texts.back}
        </Button>
        <SubmitButton
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="webhook-form-submit"
        />
      </DialogFooter>
    </form>
  );
}
