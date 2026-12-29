import { useId, useState } from "react";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SCOPES, TOKEN_LIFETIMES, type TokenLifetime } from "@/constants/bots";
import { LIMITS, TOKEN_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { toggleScope } from "@/lib/bots";
import { textAt } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { CreatedToken } from "./created-token";
import { useTokenForm } from "./use-token-form";

function lifetimeValue(lifetime: TokenLifetime): string {
  return lifetime === null ? "never" : String(lifetime);
}

function lifetimeOf(value: string): TokenLifetime {
  return TOKEN_LIFETIMES.find((lifetime) => lifetimeValue(lifetime) === value) ?? null;
}

// Name, scopes and lifetime of a new token; afterwards its secret, once. It lives only while its dialog is open.
export function TokenForm({ space, bot }: { space: Space; bot: Bot }) {
  const messages = useMessages();
  const texts = messages.integrations.token;
  const close = useCloseFormDialog();
  // The secret is confirmed once it is copied or "Done" is pressed; until then closing asks first.
  const [confirmed, setConfirmed] = useState(false);
  const form = useTokenForm(space, bot, confirmed);
  const scopesId = useId();
  const lifetimeId = useId();

  if (form.created !== null) {
    return (
      <CreatedToken
        secret={form.created.secret}
        onCopied={() => setConfirmed(true)}
        onDone={() => {
          setConfirmed(true);
          close();
        }}
      />
    );
  }
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="token-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          hint={texts.nameHint}
          error={
            form.nameError === null
              ? null
              : form.nameError === "too_long"
                ? messages.integrations.form.tooLong({ max: LIMITS.tokenNameLength })
                : messages.fieldErrors[form.nameError]
          }
          errorCode={form.nameError}
          testId="token-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.name}
              onChange={(event) => form.setField("name", event.target.value)}
              maxLength={TOKEN_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="token-name-input"
            />
          )}
        </FormField>
        <fieldset
          className="flex flex-col gap-2"
          aria-describedby={form.scopesError === null ? `${scopesId}-hint` : `${scopesId}-error ${scopesId}-hint`}
          aria-invalid={form.scopesError === null ? undefined : true}
          data-testid="token-scopes"
        >
          <legend className="text-label">{texts.scopes}</legend>
          <p id={`${scopesId}-hint`} className="text-caption text-muted">
            {texts.scopesHint}
          </p>
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {SCOPES.map((scope) => {
              const optionId = `${scopesId}-${scope}`;
              return (
                <li key={scope} className="flex items-center gap-3 px-3">
                  <Checkbox
                    id={optionId}
                    checked={form.draft.scopes.includes(scope)}
                    onCheckedChange={() => form.setField("scopes", toggleScope(form.draft.scopes, scope))}
                    data-testid="token-scope"
                    data-scope={scope}
                  />
                  <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 flex-col justify-center py-2">
                    <span className="text-label">{textAt(texts.scope, scope)}</span>
                    <span className="font-mono text-caption text-muted">{scope}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {form.scopesError !== null && (
            <p
              id={`${scopesId}-error`}
              role="alert"
              className="text-caption text-danger"
              data-testid="token-scopes-error"
              data-code={form.scopesError}
            >
              {form.scopesError === "required" ? texts.scopesRequired : messages.fieldErrors[form.scopesError]}
            </p>
          )}
        </fieldset>
        <div className="flex flex-col gap-2">
          <label htmlFor={lifetimeId} className="text-label">
            {texts.lifetime}
          </label>
          <NativeSelect
            id={lifetimeId}
            value={lifetimeValue(form.draft.lifetime)}
            onChange={(event) => form.setField("lifetime", lifetimeOf(event.target.value))}
            data-testid="token-lifetime"
          >
            {TOKEN_LIFETIMES.map((lifetime) => (
              <option key={lifetimeValue(lifetime)} value={lifetimeValue(lifetime)}>
                {lifetime === null ? texts.lifetimes.never : texts.lifetimes.days({ count: lifetime })}
              </option>
            ))}
          </NativeSelect>
        </div>
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="token-form-error"
          overrides={{ limit_reached: texts.limitReached({ max: LIMITS.tokensPerBot }) }}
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
          data-testid="token-form-submit"
        />
      </DialogFooter>
    </form>
  );
}
