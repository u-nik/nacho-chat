import { useId, useState } from "react";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LIMITS, SUBSCRIPTION_URL_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import { EVENT_TYPES, toggleEventType } from "@/lib/event-subscriptions";
import { textAt } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Bot, EventSubscription, Space } from "@/types";
import { CreatedSubscriptionSecret } from "./created-subscription-secret";
import { useSubscriptionForm } from "./use-subscription-form";

interface SubscriptionFormProps {
  space: Space;
  bot: Bot;
  // The subscription to change; null creates a new one.
  subscription: EventSubscription | null;
}

// Address and event types of a subscription; afterwards the secret of a new one, once. It lives only while its dialog
// is open.
export function SubscriptionForm({ space, bot, subscription }: SubscriptionFormProps) {
  const messages = useMessages();
  const texts = messages.integrations.subscriptions;
  const close = useCloseFormDialog();
  // The secret is confirmed once it is copied or "Done" is pressed; until then closing asks first.
  const [confirmed, setConfirmed] = useState(false);
  const { form, errors, ...flow } = useSubscriptionForm(space, bot, subscription, confirmed);
  const typesId = useId();

  if (flow.created !== null) {
    return (
      <CreatedSubscriptionSecret
        secret={flow.created.secret}
        reissued={false}
        onCopied={() => setConfirmed(true)}
        onDone={() => {
          setConfirmed(true);
          close();
        }}
      />
    );
  }

  const message = (code: FieldErrorCode | null) =>
    code === null
      ? null
      : code === "too_long"
        ? texts.form.tooLong({ max: LIMITS.eventSubscriptionUrlLength })
        : code === "not_allowed"
          ? texts.form.urlNotAllowed
          : messages.fieldErrors[code];
  const draft = form.draft;
  return (
    <form onSubmit={flow.submit} noValidate className="flex flex-col gap-6" data-testid="subscription-form">
      <fieldset disabled={flow.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.form.url}
          hint={texts.form.urlHint({ seconds: LIMITS.eventDeliveryTimeoutSeconds })}
          error={message(errors.url)}
          errorCode={errors.url}
          testId="subscription-url-input"
        >
          {(control) => (
            <Input
              {...control}
              type="url"
              inputMode="url"
              value={draft.url}
              onChange={(event) => form.setField("url", event.target.value)}
              maxLength={SUBSCRIPTION_URL_INPUT_MAX_LENGTH}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              className="font-mono"
              data-testid="subscription-url-input"
            />
          )}
        </FormField>
        <fieldset
          className="flex flex-col gap-2"
          aria-describedby={errors.eventTypes === null ? `${typesId}-hint` : `${typesId}-error ${typesId}-hint`}
          aria-invalid={errors.eventTypes === null ? undefined : true}
          data-testid="subscription-types"
        >
          <legend className="text-label">{texts.form.types}</legend>
          <p id={`${typesId}-hint`} className="text-caption text-muted">
            {texts.form.typesHint}
          </p>
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {EVENT_TYPES.map((type) => {
              const optionId = `${typesId}-${type}`;
              return (
                <li key={type} className="flex items-center gap-3 px-3">
                  <Checkbox
                    id={optionId}
                    checked={draft.eventTypes.includes(type)}
                    onCheckedChange={(on) =>
                      form.setField("eventTypes", toggleEventType(draft.eventTypes, type, on === true))
                    }
                    data-testid="subscription-type"
                    data-type={type}
                  />
                  <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 flex-col justify-center py-2">
                    <span className="text-label">{textAt(texts.types, type)}</span>
                    <span className="font-mono text-caption text-muted">{type}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {errors.eventTypes !== null && (
            <p
              id={`${typesId}-error`}
              role="alert"
              className="text-caption text-danger"
              data-testid="subscription-types-error"
              data-code={errors.eventTypes}
            >
              {errors.eventTypes === "required" ? texts.form.typesRequired : messages.fieldErrors[errors.eventTypes]}
            </p>
          )}
        </fieldset>
      </fieldset>
      {flow.error !== null && (
        <ErrorNote
          error={flow.error}
          testId="subscription-form-error"
          overrides={{ limit_reached: texts.form.limitReached({ max: LIMITS.eventSubscriptionsPerBot }) }}
        />
      )}
      <DialogFooter note={form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}>
        <DialogClose asChild>
          <Button variant="secondary" disabled={flow.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={flow.busy}
          disabled={form.outdated || (subscription !== null && !form.dirty)}
          label={subscription === null ? texts.form.create : texts.form.save}
          busyLabel={texts.form.checking}
          data-testid="subscription-form-submit"
        />
      </DialogFooter>
    </form>
  );
}
