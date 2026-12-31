import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { deliveryError, deliveryOutcome } from "@/lib/event-subscriptions";
import { atLineStart, formatDateTime } from "@/lib/format";
import { eventSubscriptionQueries } from "@/lib/queries/event-subscriptions";
import { findText } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import type { EventDelivery, EventSubscription, Space } from "@/types";

const OUTCOME_BADGES = {
  pending: "muted",
  delivered: "accent",
  failed: "danger",
  dropped: "muted",
  unknown: "muted",
} as const;

interface DeliveryListProps {
  space: Space;
  subscription: EventSubscription;
}

// The last calls of a subscription: what each was about, how it went and how long it took, never what it carried.
export function DeliveryList({ space, subscription }: DeliveryListProps) {
  const messages = useMessages();
  const texts = messages.integrations.subscriptions.deliveries;
  const queryClient = useQueryClient();
  const query = useQuery(eventSubscriptionQueries.deliveries(space.id, subscription.botId, subscription.id));
  // What the calls came to may have changed the subscription too: worker pauses and disables it.
  const reload = () => {
    void query.refetch();
    void queryClient.invalidateQueries({
      queryKey: eventSubscriptionQueries.list(space.id, subscription.botId).queryKey,
    });
  };

  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted" data-testid="deliveries-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const deliveries = query.data.items;
  return (
    <div className="flex flex-col gap-2" data-testid="deliveries" aria-busy={query.isFetching}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-muted">
          {texts.text({ max: LIMITS.eventDeliveriesListed, days: LIMITS.eventDeliveriesKeptDays })}
        </p>
        {/* Calls are made in the background and no event announces them: the list reloads on demand, and with it the
            state of the subscription. */}
        <Button variant="ghost" size="sm" disabled={query.isFetching} onClick={reload} data-testid="deliveries-refresh">
          <RefreshCw aria-hidden="true" />
          {texts.refresh}
        </Button>
      </div>
      {query.isError && <ErrorNote error={query.error} testId="deliveries-error" />}
      {deliveries.length === 0 ? (
        <p className="text-caption text-muted" data-testid="deliveries-empty">
          {texts.empty}
        </p>
      ) : (
        <ul aria-label={texts.title} className="flex flex-col divide-y divide-border" data-testid="delivery-list">
          {deliveries.map((delivery) => (
            <DeliveryRow key={delivery.id} delivery={delivery} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DeliveryRow({ delivery }: { delivery: EventDelivery }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.integrations.subscriptions.deliveries;
  const outcome = deliveryOutcome(delivery);
  const error = deliveryError(delivery);
  const typeName = findText(texts.types, delivery.type) ?? delivery.type;
  const details = [
    error === null
      ? delivery.status === null
        ? null
        : texts.status({ status: delivery.status })
      : error === "status" && delivery.status !== null
        ? texts.status({ status: delivery.status })
        : texts.errors[error],
    delivery.durationMs === null ? null : texts.duration({ ms: delivery.durationMs }),
    delivery.attempts > 1 ? texts.attempts({ count: delivery.attempts }) : null,
  ].filter((part): part is string => part !== null);
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
      data-testid="delivery-row"
      data-delivery-id={delivery.id}
      data-type={delivery.type}
      data-state={outcome}
    >
      <span className="min-w-32 text-label">{typeName}</span>
      <Badge variant={OUTCOME_BADGES[outcome]} data-testid="delivery-state">
        {texts.states[outcome]}
      </Badge>
      {details.length > 0 && (
        <span className="text-caption text-muted" data-testid="delivery-details">
          {details.join(" · ")}
        </span>
      )}
      <time className="ms-auto text-caption text-muted" dateTime={delivery.attemptedAt ?? delivery.createdAt}>
        {atLineStart(locale, formatDateTime(locale, delivery.attemptedAt ?? delivery.createdAt))}
      </time>
    </li>
  );
}
