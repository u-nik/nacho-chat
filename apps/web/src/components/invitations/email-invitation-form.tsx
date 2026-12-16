import { Send } from "lucide-react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { EMAIL_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { calendarDay } from "@/lib/invitations";
import { useMessages } from "@/messages";
import type { InvitedRole, Space } from "@/types";
import { GuestChannelPicker } from "./guest-channel-picker";
import { useEmailInvitationForm } from "./use-email-invitation-form";

const INVITED_ROLES = ["member", "guest"] as const satisfies readonly InvitedRole[];

export function EmailInvitationForm({ space }: { space: Space }) {
  const messages = useMessages();
  const form = useEmailInvitationForm(space);
  const texts = messages.invitations.email;
  // The form's own texts are more precise than the general ones: what is missing is an address.
  const fieldTexts = { ...messages.fieldErrors, required: texts.invalid, invalid: texts.invalid };
  const channelTexts = texts.channelErrors(LIMITS.guestChannelsPerInvitation);
  const untilTexts = { ...messages.fieldErrors, invalid: texts.untilInvalid };
  return (
    <form
      onSubmit={form.submit}
      noValidate
      className="flex flex-col gap-4"
      data-testid="email-invitation-form"
      data-role={form.role}
    >
      <FormField
        label={texts.label}
        error={form.fieldError === null ? null : fieldTexts[form.fieldError]}
        errorCode={form.fieldError}
        testId="invite-email"
      >
        {(control) => (
          <Input
            {...control}
            type="email"
            value={form.email}
            onChange={(event) => form.setEmail(event.target.value)}
            placeholder={texts.placeholder}
            maxLength={EMAIL_MAX_LENGTH}
            autoComplete="off"
            disabled={form.busy}
            className="max-w-sm"
            data-testid="invite-email"
          />
        )}
      </FormField>
      {form.guestsAllowed && (
        <FormField
          label={texts.role}
          hint={texts.roleHint}
          error={form.roleError === null ? null : messages.fieldErrors[form.roleError]}
          errorCode={form.roleError}
          testId="invite-role"
        >
          {(control) => (
            <div className="max-w-sm">
              <NativeSelect
                {...control}
                value={form.role}
                onChange={(event) => {
                  // The value comes back as text; only one of the offered roles is accepted.
                  const next = INVITED_ROLES.find((role) => role === event.target.value);
                  if (next !== undefined) {
                    form.setRole(next);
                  }
                }}
                disabled={form.busy}
                data-testid="invite-role"
              >
                {INVITED_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {messages.roles[role]}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </FormField>
      )}
      {form.role === "guest" && (
        <>
          <GuestChannelPicker
            space={space}
            selected={form.channels}
            onToggle={form.toggleChannel}
            disabled={form.busy}
            error={form.channelsError === null ? null : channelTexts[form.channelsError]}
            errorCode={form.channelsError}
          />
          <FormField
            label={texts.until}
            note={messages.common.optional}
            hint={texts.untilHint}
            error={form.untilError === null ? null : untilTexts[form.untilError]}
            errorCode={form.untilError}
            testId="invite-guest-until"
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                value={form.until}
                min={calendarDay(new Date())}
                onChange={(event) => form.setUntil(event.target.value)}
                disabled={form.busy}
                className="max-w-56"
                data-testid="invite-guest-until"
              />
            )}
          </FormField>
        </>
      )}
      <div>
        <Button type="submit" disabled={form.busy} aria-busy={form.busy} data-testid="invite-email-submit">
          <Send aria-hidden="true" />
          {texts.submit}
        </Button>
      </div>
      {form.guestsLost && (
        <Notice tone="warning" role="alert" title={texts.guestsLost.title} testId="invite-guests-lost">
          {texts.guestsLost.text}
        </Notice>
      )}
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
