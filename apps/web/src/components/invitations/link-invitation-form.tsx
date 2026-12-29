import { Link as RouterLink } from "@tanstack/react-router";
import { Link2 } from "lucide-react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { INVITATION_LINK_DAYS, INVITATION_LINK_USES, LIMITS } from "@/constants/limits";
import { can } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreatedLink } from "./created-link";
import { useLinkInvitationForm } from "./use-link-invitation-form";

export function LinkInvitationForm({ space }: { space: Space }) {
  const messages = useMessages();
  const form = useLinkInvitationForm(space);
  const texts = messages.invitations.link;
  // A link just created stays, even if someone turns invitation links off in the meantime.
  const createdLink = form.created !== null && (
    <CreatedLink
      url={form.created.url ?? null}
      unconfirmed={form.unconfirmed}
      onCopied={form.confirmCopied}
      onDone={form.dismiss}
    />
  );

  if (!space.settings.invitationLinksEnabled) {
    return (
      <div className="flex flex-col gap-4">
        <Notice
          testId="invitation-links-disabled"
          actions={
            can(space, "space.manage") ? (
              <RouterLink
                to="/s/$slug/settings"
                params={{ slug: space.slug }}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                {texts.enable}
              </RouterLink>
            ) : undefined
          }
        >
          {texts.disabled}
        </Notice>
        {createdLink}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={form.submit} noValidate className="flex flex-col gap-3" data-testid="link-invitation-form">
        <fieldset disabled={form.busy} className="flex flex-wrap items-start gap-4">
          <FormField
            label={texts.days}
            error={
              form.daysInvalid
                ? texts.daysInvalid({ min: INVITATION_LINK_DAYS.min, max: INVITATION_LINK_DAYS.max })
                : null
            }
            testId="invite-link-days"
          >
            {(control) => (
              <Input
                {...control}
                value={form.days}
                onChange={(event) => form.setDays(event.target.value)}
                inputMode="numeric"
                autoComplete="off"
                className="w-32"
                data-testid="invite-link-days"
              />
            )}
          </FormField>
          <FormField
            label={texts.uses}
            note={messages.common.optional}
            hint={texts.usesHint}
            error={
              form.usesInvalid
                ? texts.usesInvalid({ min: INVITATION_LINK_USES.min, max: INVITATION_LINK_USES.max })
                : null
            }
            testId="invite-link-uses"
          >
            {(control) => (
              <Input
                {...control}
                value={form.uses}
                onChange={(event) => form.setUses(event.target.value)}
                inputMode="numeric"
                autoComplete="off"
                className="w-32"
                data-testid="invite-link-uses"
              />
            )}
          </FormField>
        </fieldset>
        {form.error !== null && (
          <ErrorNote
            error={form.error}
            testId="invite-link-error"
            overrides={{
              limit_reached: messages.invitations.limitReached({ perDay: LIMITS.invitationsPerSpaceAndDay }),
            }}
          />
        )}
        <div className="flex flex-col gap-2">
          <div>
            <Button
              type="submit"
              variant="secondary"
              disabled={form.busy || form.unconfirmed}
              aria-busy={form.busy}
              aria-describedby={form.unconfirmed ? "invite-link-pending" : undefined}
              data-testid="invite-link-submit"
            >
              <Link2 aria-hidden="true" />
              {texts.submit}
            </Button>
          </div>
          {form.unconfirmed && (
            <p id="invite-link-pending" className="text-caption text-muted" data-testid="invite-link-pending">
              {texts.created.pending}
            </p>
          )}
        </div>
      </form>
      {createdLink}
    </div>
  );
}
