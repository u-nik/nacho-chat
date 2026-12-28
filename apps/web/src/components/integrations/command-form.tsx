import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import {
  BOT_NAME_INPUT_MAX_LENGTH,
  COMMAND_DESCRIPTION_INPUT_MAX_LENGTH,
  COMMAND_NAME_INPUT_MAX_LENGTH,
  COMMAND_URL_INPUT_MAX_LENGTH,
  COMMAND_USAGE_INPUT_MAX_LENGTH,
  LIMITS,
} from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { commandUsage, NEW_BOT } from "@/lib/custom-commands";
import { botQueries } from "@/lib/queries/bots";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { CustomCommand, Space } from "@/types";
import { CreatedCommandSecret } from "./created-command-secret";
import { useCommandForm } from "./use-command-form";

// Name, arguments, description, address and mentions of a custom command, and for a new one the bot it answers as;
// afterwards the secret of a new one, once. It lives only while its dialog is open.
export function CommandForm({ space, command }: { space: Space; command: CustomCommand | null }) {
  const messages = useMessages();
  const texts = messages.integrations.commands.form;
  const close = useCloseFormDialog();
  // The secret is confirmed once it is copied or "Done" is pressed; until then closing asks first.
  const [confirmed, setConfirmed] = useState(false);
  const { form, errors, ...flow } = useCommandForm(space, command, confirmed);
  // Only a new command chooses its bot.
  const bots = useInfiniteQuery({ ...botQueries.list(space.id), enabled: command === null });
  const botId = useId();
  const mentionsId = useId();
  const existing = bots.data?.pages.flatMap((page) => page.items) ?? [];

  if (flow.created !== null) {
    return (
      <CreatedCommandSecret
        name={flow.created.command.name}
        secret={flow.created.secret}
        onCopied={() => setConfirmed(true)}
        onDone={() => {
          setConfirmed(true);
          close();
        }}
      />
    );
  }

  const message = (code: FieldErrorCode | null, max: number, special: Partial<Record<FieldErrorCode, string>> = {}) =>
    code === null ? null : code === "too_long" ? texts.tooLong({ max }) : (special[code] ?? messages.fieldErrors[code]);
  const draft = form.draft;
  const description = trimSpace(draft.description);
  return (
    <form onSubmit={flow.submit} noValidate className="flex flex-col gap-6" data-testid="command-form">
      <fieldset disabled={flow.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          hint={texts.nameHint({ max: LIMITS.customCommandNameLength })}
          error={message(errors.name, LIMITS.customCommandNameLength, { reserved: texts.nameReserved })}
          errorCode={errors.name}
          testId="command-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.name}
              onChange={(event) => form.setField("name", event.target.value)}
              maxLength={COMMAND_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              data-testid="command-name-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.usageHint}
          note={messages.common.optional}
          hint={texts.usageHintHint}
          error={message(errors.usageHint, LIMITS.customCommandUsageLength)}
          errorCode={errors.usageHint}
          testId="command-usage-input"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.usageHint}
              onChange={(event) => form.setField("usageHint", event.target.value)}
              maxLength={COMMAND_USAGE_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="command-usage-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.description}
          note={messages.common.optional}
          hint={texts.descriptionHint}
          error={message(errors.description, LIMITS.customCommandDescriptionLength)}
          errorCode={errors.description}
          testId="command-description-input"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.description}
              onChange={(event) => form.setField("description", event.target.value)}
              maxLength={COMMAND_DESCRIPTION_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="command-description-input"
            />
          )}
        </FormField>
        <div className="flex flex-col gap-1 rounded-control border border-border bg-surface px-3 py-2">
          <p className="text-caption text-muted">{texts.preview}</p>
          <p className="truncate font-mono text-code" data-testid="command-preview">
            {commandUsage(draft.name, draft.usageHint)}
          </p>
          {description !== "" && <p className="truncate text-caption text-muted">{description}</p>}
        </div>
        <FormField
          label={texts.url}
          hint={texts.urlHint}
          error={message(errors.url, LIMITS.customCommandUrlLength, { not_allowed: texts.urlNotAllowed })}
          errorCode={errors.url}
          testId="command-url-input"
        >
          {(control) => (
            <Input
              {...control}
              type="url"
              inputMode="url"
              value={draft.url}
              onChange={(event) => form.setField("url", event.target.value)}
              maxLength={COMMAND_URL_INPUT_MAX_LENGTH}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              className="font-mono"
              data-testid="command-url-input"
            />
          )}
        </FormField>
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={mentionsId}>{texts.mentions}</Label>
            <p id={`${mentionsId}-hint`} className="text-caption text-muted">
              {texts.mentionsHint}
            </p>
          </div>
          <Switch
            id={mentionsId}
            aria-describedby={`${mentionsId}-hint`}
            checked={draft.mentions}
            onCheckedChange={(checked) => form.setField("mentions", checked)}
            data-testid="command-mentions"
          />
        </div>
        {command === null && (
          <>
            <div className="flex flex-col gap-2">
              <Label htmlFor={botId}>{texts.bot}</Label>
              <NativeSelect
                id={botId}
                value={draft.botId}
                onChange={(event) => form.setField("botId", event.target.value)}
                aria-describedby={`${botId}-hint`}
                data-testid="command-bot"
              >
                <option value={NEW_BOT}>{texts.newBot}</option>
                {existing.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </NativeSelect>
              <p id={`${botId}-hint`} className="text-caption text-muted">
                {texts.botHint}
              </p>
              {bots.isError && <ErrorNote error={bots.error} testId="command-bots-error" />}
              {bots.hasNextPage && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={bots.isFetchingNextPage}
                    onClick={() => void bots.fetchNextPage()}
                    data-testid="command-bots-more"
                  >
                    {bots.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
                  </Button>
                </div>
              )}
            </div>
            {draft.botId === NEW_BOT && (
              <FormField
                label={texts.botName}
                error={message(errors["bot.name"], LIMITS.botNameLength)}
                errorCode={errors["bot.name"]}
                testId="command-bot-name-input"
              >
                {(control) => (
                  <Input
                    {...control}
                    value={draft.botName}
                    onChange={(event) => form.setField("botName", event.target.value)}
                    maxLength={BOT_NAME_INPUT_MAX_LENGTH}
                    autoComplete="off"
                    data-testid="command-bot-name-input"
                  />
                )}
              </FormField>
            )}
          </>
        )}
      </fieldset>
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {flow.error !== null && (
        <ErrorNote
          error={flow.error}
          testId="command-form-error"
          overrides={{
            limit_reached: texts.limitReached({ max: LIMITS.customCommandsPerSpace, bots: LIMITS.botsPerSpace }),
          }}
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
          disabled={form.outdated || (command !== null && !form.dirty)}
          label={command === null ? texts.create : texts.save}
          busyLabel={command === null ? texts.creating : texts.saving}
          data-testid="command-form-submit"
        />
      </DialogFooter>
    </form>
  );
}
