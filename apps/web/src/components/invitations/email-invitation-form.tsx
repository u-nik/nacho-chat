import { Send } from "lucide-react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EMAIL_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useEmailInvitationForm } from "./use-email-invitation-form";

export function EmailInvitationForm({ space }: { space: Space }) {
  const messages = useMessages();
  const form = useEmailInvitationForm(space);
  const texts = messages.invitations.email;
  // Die eigenen Texte des Formulars sind genauer als die allgemeinen: Was fehlt, ist eine Adresse.
  const fieldTexts = { ...messages.fieldErrors, required: texts.invalid, invalid: texts.invalid };
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-3" data-testid="email-invitation-form">
      <FormField
        label={texts.label}
        error={form.fieldError === null ? null : fieldTexts[form.fieldError]}
        errorCode={form.fieldError}
        testId="invite-email"
      >
        {(control) => (
          <div className="flex flex-wrap gap-2">
            <Input
              {...control}
              type="email"
              value={form.email}
              onChange={(event) => form.setEmail(event.target.value)}
              placeholder={texts.placeholder}
              maxLength={EMAIL_MAX_LENGTH}
              autoComplete="off"
              disabled={form.busy}
              className="max-w-sm flex-1"
              data-testid="invite-email"
            />
            <Button type="submit" disabled={form.busy} aria-busy={form.busy} data-testid="invite-email-submit">
              <Send aria-hidden="true" />
              {texts.submit}
            </Button>
          </div>
        )}
      </FormField>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="invite-email-form-error"
          overrides={{ limit_reached: messages.invitations.limitReached(LIMITS.invitationsPerSpaceAndDay) }}
        />
      )}
    </form>
  );
}
