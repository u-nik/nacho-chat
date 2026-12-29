import { useQuery } from "@tanstack/react-query";
import { BellRing, ChevronDown, ChevronUp, KeyRound, Pencil, Plus, Power, Send, Trash2 } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Notice } from "@/components/layout/notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { subscriptionState } from "@/lib/event-subscriptions";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { publicConfig } from "@/lib/public-config";
import { eventSubscriptionQueries } from "@/lib/queries/event-subscriptions";
import { findText } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import type { Bot, EventSubscription, Space } from "@/types";
import { DeliveryList } from "./delivery-list";
import { SubscriptionDialog } from "./subscription-dialog";
import { SubscriptionSecretDialog } from "./subscription-secret-dialog";
import { useSubscriptionActions } from "./use-subscription-actions";

const STATE_BADGES = {
  active: "accent",
  paused: "warning",
  disabled: "danger",
  off: "muted",
  unknown: "muted",
} as const;

interface SubscriptionListProps {
  space: Space;
  bot: Bot;
}

// The event subscriptions of a bot with their state, adding one, and what can be done about each (3.26).
export function SubscriptionList({ space, bot }: SubscriptionListProps) {
  const messages = useMessages();
  const texts = messages.integrations.subscriptions;
  const query = useQuery(eventSubscriptionQueries.list(space.id, bot.id));
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const actions = useSubscriptionActions(space, bot, (created) => setSecret(created.secret));
  const region = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-col">
        <h3 id={titleId} className="text-label">
          {texts.title}
        </h3>
        <p className="text-caption text-muted">{texts.text({ max: LIMITS.eventSubscriptionsPerBot })}</p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setCreating(true)}
        disabled={
          !publicConfig.outboundIntegrations ||
          (query.data !== undefined && query.data.items.length >= LIMITS.eventSubscriptionsPerBot)
        }
        data-testid="subscription-create"
      >
        <Plus aria-hidden="true" />
        {texts.add}
      </Button>
    </div>
  );
  const dialogs = (
    <>
      <SubscriptionDialog
        space={space}
        bot={bot}
        subscription={null}
        open={creating}
        onOpenChange={setCreating}
        fallbackFocus={() => region.current}
      />
      <SubscriptionSecretDialog secret={secret} onClose={() => setSecret(null)} fallbackFocus={() => region.current} />
    </>
  );

  let content: ReactNode;
  if (query.isPending) {
    content = (
      <p role="status" className="text-caption text-muted" data-testid="subscriptions-pending">
        {messages.loading}
      </p>
    );
  } else if (query.data === undefined) {
    content = <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  } else if (query.data.items.length === 0) {
    content = (
      <p className="text-caption text-muted" data-testid="subscriptions-empty">
        {texts.empty}
      </p>
    );
  } else {
    content = (
      <ul
        aria-labelledby={titleId}
        aria-busy={actions.busy}
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="subscription-list"
      >
        {query.data.items.map((subscription) => (
          <SubscriptionRow
            key={subscription.id}
            space={space}
            bot={bot}
            subscription={subscription}
            actions={actions}
            fallbackFocus={() => region.current}
          />
        ))}
      </ul>
    );
  }
  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-2" data-testid="subscriptions">
      {header}
      {!publicConfig.outboundIntegrations && (
        <Notice tone="warning" testId="subscriptions-integrations-off">
          {texts.integrationsOff}
        </Notice>
      )}
      {query.isError && query.data !== undefined && <ErrorNote error={query.error} testId="subscriptions-error" />}
      {content}
      {dialogs}
    </div>
  );
}

interface SubscriptionRowProps {
  space: Space;
  bot: Bot;
  subscription: EventSubscription;
  actions: ReturnType<typeof useSubscriptionActions>;
  fallbackFocus: () => HTMLElement | null;
}

// One subscription: where its calls go, what it hears of, whether its calls go out, and its last calls on demand.
function SubscriptionRow({ space, bot, subscription, actions, fallbackFocus }: SubscriptionRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.integrations.subscriptions;
  const [editing, setEditing] = useState(false);
  const [showCalls, setShowCalls] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const callsId = useId();
  const state = subscriptionState(subscription);
  const note =
    state === "disabled" && subscription.disabledAt !== null
      ? texts.notes.disabled({
          date: formatDateTime(locale, subscription.disabledAt),
          hours: LIMITS.eventDeliveryRetryHours,
        })
      : state === "paused" && subscription.pausedUntil !== null
        ? texts.notes.paused({
            time: formatTime(locale, subscription.pausedUntil),
            waiting: LIMITS.eventDeliveriesWaiting,
          })
        : state === "off"
          ? texts.notes.off
          : subscription.failingSince !== null
            ? texts.notes.failing({
                date: formatDateTime(locale, subscription.failingSince),
                hours: LIMITS.eventDeliveryRetryHours,
              })
            : null;
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="flex flex-col gap-2 p-3"
      data-testid="subscription-row"
      data-subscription-id={subscription.id}
      data-state={state}
    >
      <div className="flex flex-wrap items-center gap-2">
        <BellRing aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-mono text-caption" data-testid="subscription-url">
          {subscription.url}
        </span>
        <Badge variant={STATE_BADGES[state]} data-testid="subscription-state">
          {texts.states[state]}
        </Badge>
      </div>
      <ul aria-label={texts.form.types} className="flex flex-wrap gap-1" data-testid="subscription-types-shown">
        {subscription.eventTypes.map((type) => (
          <li key={type}>
            <Badge variant="muted">{findText(texts.types, type) ?? type}</Badge>
          </li>
        ))}
      </ul>
      <p className="text-caption text-muted">
        {texts.createdBy({
          name: memberLabel(subscription.createdBy, messages.members.deletedAccount),
          date: formatDate(locale, subscription.createdAt),
        })}
      </p>
      {note !== null && (
        <p className="text-caption" data-testid="subscription-note">
          {note}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {state === "disabled" && (
          <Button
            size="sm"
            disabled={actions.busy}
            onClick={() => actions.enable(subscription)}
            data-testid="subscription-enable"
          >
            <Power aria-hidden="true" />
            {texts.enable}
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          disabled={actions.busy || state === "off"}
          onClick={() => actions.test(subscription)}
          data-testid="subscription-test"
        >
          <Send aria-hidden="true" />
          {texts.test.button}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={showCalls}
          aria-controls={callsId}
          onClick={() => setShowCalls((shown) => !shown)}
          data-testid="subscription-calls"
        >
          {showCalls ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          {showCalls ? texts.deliveries.hide : texts.deliveries.show}
        </Button>
        {/* Not while an action runs: a removal that succeeds would take the form and what was typed with it. */}
        <Button
          variant="ghost"
          size="sm"
          disabled={actions.busy}
          onClick={() => setEditing(true)}
          data-testid="subscription-edit"
        >
          <Pencil aria-hidden="true" />
          {texts.edit.button}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={actions.busy}
          onClick={() => actions.reissue(subscription)}
          data-testid="subscription-reissue"
        >
          <KeyRound aria-hidden="true" />
          {texts.reissue.button}
        </Button>
        <Button
          variant="dangerGhost"
          size="sm"
          disabled={actions.busy}
          onClick={() => actions.remove(subscription)}
          data-testid="subscription-remove"
        >
          <Trash2 aria-hidden="true" />
          {texts.remove.button}
        </Button>
      </div>
      <div id={callsId} hidden={!showCalls}>
        {showCalls && <DeliveryList space={space} subscription={subscription} />}
      </div>
      <SubscriptionDialog
        space={space}
        bot={bot}
        subscription={subscription}
        open={editing}
        onOpenChange={setEditing}
        fallbackFocus={() => row.current ?? fallbackFocus()}
      />
    </li>
  );
}
