import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  MEMBER_PHONE_INPUT_MAX_LENGTH,
  MEMBER_TITLE_INPUT_MAX_LENGTH,
  NAME_INPUT_MAX_LENGTH,
} from "@/constants/limits";
import type { MemberProfileField } from "@/lib/profile";
import { useMessages } from "@/messages";
import type { MemberProfileFormState } from "./use-member-profile-form";

interface MemberProfileFormProps {
  form: MemberProfileFormState;
  // The picture above is saving: until then, neither saving nor cancelling.
  waiting: boolean;
}

// The fields of the dialog "Your profile in this space"; they live only while the dialog is open.
export function MemberProfileForm({ form, waiting }: MemberProfileFormProps) {
  const messages = useMessages();
  const texts = messages.members.profile;
  const errorOf = (field: MemberProfileField) => {
    const code = form.fieldErrors[field];
    return { error: code === null ? null : messages.fieldErrors[code], errorCode: code };
  };
  return (
    // Without a box of its own: its buttons stick to the lower edge of the whole dialog, not only below its fields.
    <form onSubmit={form.submit} noValidate className="contents">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.displayName}
          note={messages.common.optional}
          hint={texts.displayNameHint}
          {...errorOf("displayName")}
          testId="display-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.displayName}
              onChange={(event) => form.setField("displayName", event.target.value)}
              maxLength={NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              // Whoever opens the dialog usually wants to type; the picture above comes second.
              data-autofocus
              data-testid="display-name-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.memberTitle}
          note={messages.common.optional}
          hint={texts.memberTitleHint}
          {...errorOf("title")}
          testId="member-title-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.title}
              onChange={(event) => form.setField("title", event.target.value)}
              maxLength={MEMBER_TITLE_INPUT_MAX_LENGTH}
              autoComplete="organization-title"
              data-testid="member-title-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.phone}
          note={messages.common.optional}
          hint={texts.phoneHint}
          {...errorOf("phone")}
          testId="member-phone-input"
        >
          {(control) => (
            <Input
              {...control}
              type="tel"
              value={form.draft.phone}
              onChange={(event) => form.setField("phone", event.target.value)}
              maxLength={MEMBER_PHONE_INPUT_MAX_LENGTH}
              autoComplete="tel"
              data-testid="member-phone-input"
            />
          )}
        </FormField>
      </fieldset>
      {form.error !== null && <ErrorNote error={form.error} testId="display-name-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy || waiting}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          disabled={waiting}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid="display-name-submit"
        />
      </DialogFooter>
    </form>
  );
}
