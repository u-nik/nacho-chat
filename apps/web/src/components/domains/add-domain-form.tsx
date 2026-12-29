import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DOMAIN_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import { useAddDomainForm } from "./use-add-domain-form";

// The content of the "Add domain" dialog; it lives only while the dialog is open.
export function AddDomainForm({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const texts = messages.settings.domains.add;
  const form = useAddDomainForm(spaceId);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="add-domain-form">
      <fieldset disabled={form.busy}>
        <FormField
          label={texts.domain}
          hint={texts.domainHint}
          error={form.problem === null ? null : texts.problems[form.problem]}
          errorCode={form.problem}
          testId="add-domain-name"
        >
          {(control) => (
            <Input
              {...control}
              value={form.domain}
              onChange={(event) => form.setDomain(event.target.value)}
              placeholder={texts.domainPlaceholder}
              maxLength={DOMAIN_INPUT_MAX_LENGTH}
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="add-domain-name"
            />
          )}
        </FormField>
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="add-domain-error"
          overrides={{ limit_reached: texts.limitReached({ max: LIMITS.domainsPerSpace }) }}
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
          data-testid="add-domain-submit"
        />
      </DialogFooter>
    </form>
  );
}
