import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { type FormDialogGuard, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { BotBadge } from "@/components/members/bot-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { formatDate } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { webhookQueries } from "@/lib/queries/webhooks";
import { webhookPause, webhookRights, webhookState } from "@/lib/webhooks";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, CreatedIncomingWebhook, Space } from "@/types";
import { CreatedWebhook } from "./created-webhook";
import { useWebhookActions } from "./use-webhook-actions";
import { WebhookForm } from "./webhook-form";

interface ChannelWebhooksProps {
  space: Space;
  conversation: Conversation;
}

const STATE_BADGES = { active: "accent", inactive: "warning", revoked: "muted" } as const;

// What the list and the address report to the dialog. Rendered with them, never with the form: coming back from the
// form, it reports again and replaces what the form reported last.
function WebhooksGuard(guard: FormDialogGuard) {
  useFormDialogGuard(guard);
  return null;
}

// The content of a channel's "Webhooks" dialog: the list, with replacing an address and revoking, and creating a new
// one. An address appears once, right after it was created or replaced; closing asks first until it is copied.
export function ChannelWebhooks({ space, conversation }: ChannelWebhooksProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.webhooks;
  const list = webhookQueries.list(space.id, conversation.id);
  const query = useQuery(list);
  // Archiving or restoring the channel while the dialog is open changes whether its webhooks post.
  const queryClient = useQueryClient();
  const archivedAt = useRef(conversation.archivedAt);
  useEffect(() => {
    if (archivedAt.current !== conversation.archivedAt) {
      archivedAt.current = conversation.archivedAt;
      void queryClient.invalidateQueries({ queryKey: list.queryKey });
    }
  }, [conversation.archivedAt, queryClient, list.queryKey]);
  // "form": creating one. Otherwise the list, or the address just created or replaced.
  const [view, setView] = useState<"list" | "form">("list");
  const [created, setCreated] = useState<CreatedIncomingWebhook | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const show = (next: CreatedIncomingWebhook) => {
    setConfirmed(false);
    setCreated(next);
    setView("list");
  };
  const actions = useWebhookActions(space, conversation, show);
  const guard = <WebhooksGuard dirty={created !== null && !confirmed} busy={actions.busy} />;

  const rights = webhookRights(space, conversation);

  if (created !== null) {
    return (
      <>
        {guard}
        <CreatedWebhook
          url={created.url}
          onCopied={() => setConfirmed(true)}
          onDone={() => {
            setConfirmed(true);
            setCreated(null);
          }}
        />
      </>
    );
  }
  if (view === "form") {
    return <WebhookForm space={space} conversation={conversation} onCreated={show} onBack={() => setView("list")} />;
  }
  if (query.isPending) {
    return (
      <>
        {guard}
        <p role="status" className="text-muted" data-testid="webhooks-pending">
          {messages.loading}
        </p>
      </>
    );
  }
  if (query.data === undefined) {
    return (
      <>
        {guard}
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      </>
    );
  }
  const webhooks = query.data.items;
  return (
    <div className="flex flex-col gap-4" data-testid="channel-webhooks">
      {guard}
      {query.isError && <ErrorNote error={query.error} testId="webhooks-error" />}
      {conversation.archivedAt !== null ? (
        <p className="text-caption text-muted" data-testid="webhooks-archived">
          {texts.archived}
        </p>
      ) : (
        !rights.create && (
          <p className="text-caption text-muted" data-testid="webhooks-no-create">
            {rights.reissue ? texts.noCreate : texts.noPost}
          </p>
        )
      )}
      {webhooks.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="webhooks-empty">
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.list}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="webhook-list"
        >
          {webhooks.map((webhook) => {
            const state = webhookState(webhook, conversation);
            const pause = webhookPause(webhook, conversation);
            const bot = memberLabel(webhook.bot, messages.members.deletedAccount);
            const details = [
              texts.createdBy({
                name: memberLabel(webhook.createdBy, messages.members.deletedAccount),
                date: formatDate(locale, webhook.createdAt),
              }),
              webhook.reissuedAt === null ? null : texts.reissued({ date: formatDate(locale, webhook.reissuedAt) }),
              webhook.revokedAt === null ? null : texts.revokedOn({ date: formatDate(locale, webhook.revokedAt) }),
            ].filter((part) => part !== null);
            return (
              <li
                key={webhook.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3"
                data-testid="webhook-row"
                data-webhook-id={webhook.id}
                data-state={state}
                data-bot={bot}
              >
                <Avatar id={webhook.bot.id} name={webhook.bot.name} src={webhook.bot.avatarUrl} size="sm" />
                <div className="flex min-w-40 flex-1 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-label">
                    <span className="truncate">{bot}</span>
                    <BotBadge kind={webhook.bot.kind} />
                    <Badge variant={STATE_BADGES[state]} data-testid="webhook-state">
                      {texts.state[state]}
                    </Badge>
                    {webhook.mentionChannel && (
                      <Badge variant="muted" data-testid="webhook-mention-channel-badge">
                        {texts.mentionChannel}
                      </Badge>
                    )}
                  </p>
                  <p className="text-caption text-muted">{details.join(" · ")}</p>
                  {pause !== null && pause !== "archived" && (
                    <p className="text-caption text-muted" data-testid="webhook-inactive" data-pause={pause}>
                      {texts.inactive[pause]}
                    </p>
                  )}
                </div>
                {state !== "revoked" && (
                  <div className="flex gap-2">
                    {/* A webhook whose bot was removed never posts again: a new address would be of no use. */}
                    {rights.reissue && pause !== "botRemoved" && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={actions.busy}
                        onClick={() => actions.reissue(webhook)}
                        data-testid="webhook-reissue"
                      >
                        {texts.reissue}
                      </Button>
                    )}
                    <Button
                      variant="dangerGhost"
                      size="sm"
                      disabled={actions.busy}
                      onClick={() => actions.revoke(webhook)}
                      data-testid="webhook-revoke"
                    >
                      {texts.revoke}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={actions.busy}>
            {messages.common.close}
          </Button>
        </DialogClose>
        {rights.create && (
          <Button disabled={actions.busy} onClick={() => setView("form")} data-testid="webhook-create">
            <Plus aria-hidden="true" />
            {texts.create}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
