import { Link2 } from "lucide-react";
import { useId } from "react";
import { CreatedLink } from "@/components/invitations/created-link";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import type { SharingOffer } from "@/lib/shared-channels";
import { useLocale, useMessages } from "@/messages";
import type { Conversation } from "@/types";
import type { ChannelSharing as Sharing } from "./use-channel-sharing";

interface ChannelSharingProps {
  conversation: Conversation;
  offer: Exclude<SharingOffer, "absent">;
  sharing: Sharing;
}

// "Share with another space" in a channel's settings, for whoever shares channels (3.27): while the channel is not
// shared, its open invitation and a new link; while it is, with whom and since when, and the end of it.
export function ChannelSharing({ conversation, offer, sharing }: ChannelSharingProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.channel.sharing;
  const headingId = useId();
  const shared = conversation.shared ?? null;

  if (offer === "shared" && shared !== null) {
    return (
      <section
        aria-labelledby={headingId}
        className="flex flex-col gap-3"
        data-testid="channel-sharing"
        data-state="shared"
        data-space={shared.spaceName}
        data-origin={shared.origin}
      >
        <h3 id={headingId} className="text-label">
          {texts.titleShared}
        </h3>
        <div className="flex flex-wrap items-center gap-3 rounded-surface border border-border p-3">
          <Link2 aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="truncate text-label" data-testid="channel-sharing-space">
              {texts.sharedWith({ space: shared.spaceName })}
            </p>
            <p className="text-caption text-muted" data-testid="channel-sharing-since" data-since={shared.since}>
              {(shared.origin ? texts.sharedSince : texts.acceptedSince)({ date: formatDate(locale, shared.since) })}
            </p>
          </div>
          <Button
            variant="dangerGhost"
            size="sm"
            disabled={sharing.busy}
            onClick={sharing.end}
            data-testid="channel-sharing-end"
          >
            {texts.end}
          </Button>
        </div>
        <p className="text-caption text-muted">{texts.endHint}</p>
      </section>
    );
  }

  const { open, created } = sharing;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3"
      data-testid="channel-sharing"
      data-state="invite"
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-label">
          {texts.title}
        </h3>
        <p className="text-caption text-muted">{texts.text({ count: LIMITS.channelInvitationDays })}</p>
      </div>
      {created !== null && (
        <CreatedLink
          url={created.url ?? null}
          note={texts.validUntil({ date: formatDate(locale, created.expiresAt) })}
          unconfirmed={sharing.unconfirmed}
          onCopied={sharing.confirmCopied}
          onDone={sharing.dismiss}
        />
      )}
      {sharing.loading && (
        <p role="status" className="text-caption text-muted" data-testid="channel-invitations-pending">
          {messages.loading}
        </p>
      )}
      {sharing.loadError !== null && <ErrorNote error={sharing.loadError} testId="channel-invitations-error" />}
      {open.length > 0 && (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-label={texts.openInvitations}
          aria-busy={sharing.busy}
          data-testid="channel-invitation-list"
        >
          {open.map((invitation) => (
            <li
              key={invitation.id}
              className="flex flex-wrap items-center gap-3 px-3 py-2"
              data-testid="channel-invitation-row"
              data-invitation-id={invitation.id}
              data-expires-at={invitation.expiresAt}
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="text-label">{texts.openInvitation}</p>
                <p className="text-caption text-muted">
                  {texts.validUntil({ date: formatDate(locale, invitation.expiresAt) })}
                </p>
              </div>
              <Button
                variant="dangerGhost"
                size="sm"
                disabled={sharing.busy}
                onClick={() => sharing.revoke(invitation)}
                data-testid="channel-invitation-revoke"
              >
                {texts.revoke}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {sharing.error !== null && <ErrorNote error={sharing.error} testId="channel-sharing-error" />}
      <div className="flex flex-col items-start gap-1">
        <Button
          variant="secondary"
          disabled={sharing.busy}
          aria-busy={sharing.busy}
          onClick={sharing.create}
          data-testid="channel-sharing-create"
        >
          <Link2 aria-hidden="true" />
          {open.length > 0 ? texts.renew : texts.create}
        </Button>
        {open.length > 0 && <p className="text-caption text-muted">{texts.renewHint}</p>}
      </div>
    </section>
  );
}
