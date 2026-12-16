import { LIMITS } from "../constants/limits.ts";
import type { Schema } from "../types/schema.ts";
import { integrationAddressProblem } from "./integration-address.ts";
import { trimSpace } from "./text.ts";

// Event subscriptions of a bot (specification 3.26). The checks mirror the server's and are never stricter: whether
// the installation may call an address, and whether it answers the challenge, only the server says.

type EventSubscription = Schema<"EventSubscription">;
type EventDelivery = Schema<"EventDelivery">;
export type EventType = Schema<"EventType">;

// Every type a bot can subscribe to, in the order of the API description, which is also the order the server stores.
export const EVENT_TYPES: readonly EventType[] = [
  "message.created",
  "message.changed",
  "message.deleted",
  "reaction.added",
  "reaction.removed",
  "bot.added",
  "bot.removed",
  "member.joined",
  "member.left",
  "bot.mentioned",
];

// A type, not an interface: the record form needs its index signature.
export type SubscriptionDraft = {
  url: string;
  eventTypes: readonly EventType[];
};

// What the form of a subscription starts from; a new one hears of mentions, the reason most bots exist.
export function subscriptionDraft(subscription: { url: string; eventTypes: readonly EventType[] }): SubscriptionDraft {
  return { url: subscription.url, eventTypes: subscription.eventTypes };
}

export const NEW_SUBSCRIPTION = { etag: "", url: "", eventTypes: ["bot.mentioned"] as readonly EventType[] };

export function subscriptionUrlProblem(url: string): "required" | "too_long" | "invalid" | null {
  return integrationAddressProblem(url, LIMITS.eventSubscriptionUrlLength);
}

export function eventTypesProblem(eventTypes: readonly EventType[]): "required" | null {
  return eventTypes.length === 0 ? "required" : null;
}

// Turns a type on or off, keeping the order of the description. A type a newer server knows and this client does not
// stays, at the end: an old tab does not take it away.
export function toggleEventType(eventTypes: readonly EventType[], type: EventType, on: boolean): EventType[] {
  const known = EVENT_TYPES.filter((entry) => (entry === type ? on : eventTypes.includes(entry)));
  return [...known, ...eventTypes.filter((entry) => !EVENT_TYPES.includes(entry))];
}

export function subscriptionBody(draft: SubscriptionDraft): Schema<"EventSubscriptionCreate"> {
  return { url: trimSpace(draft.url), eventTypes: [...draft.eventTypes] };
}

// Only what the person changed goes to the server: this keeps what others saved in the other field meanwhile.
export function subscriptionUpdate(changes: Partial<SubscriptionDraft>): Schema<"EventSubscriptionUpdate"> {
  return {
    ...(changes.url === undefined ? {} : { url: trimSpace(changes.url) }),
    ...(changes.eventTypes === undefined ? {} : { eventTypes: [...changes.eventTypes] }),
  };
}

export type SubscriptionState = EventSubscription["state"];

// The state of a subscription; one this client does not know yet counts as one whose calls do not go out.
export function subscriptionState(subscription: Pick<EventSubscription, "state">): SubscriptionState | "unknown" {
  const { state } = subscription;
  return state === "active" || state === "paused" || state === "disabled" || state === "off" ? state : "unknown";
}

// The subscriptions of a bot as the list shows them after a change: the oldest first, as the server sorts them.
export function withSubscription(list: readonly EventSubscription[], saved: EventSubscription): EventSubscription[] {
  const others = list.filter((entry) => entry.id !== saved.id);
  return [...others, saved].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export type DeliveryOutcome = "pending" | "delivered" | "failed" | "dropped" | "unknown";

// How a call went, as the list of calls shows it; a state this client does not know yet stays unknown.
export function deliveryOutcome(delivery: Pick<EventDelivery, "state">): DeliveryOutcome {
  const { state } = delivery;
  return state === "pending" || state === "delivered" || state === "failed" || state === "dropped" ? state : "unknown";
}

export type DeliveryError = NonNullable<EventDelivery["error"]>;

// Why the last attempt of a call failed, if it did; a reason this client does not know yet stays unknown.
export function deliveryError(delivery: Pick<EventDelivery, "error">): DeliveryError | "unknown" | null {
  const error = delivery.error ?? null;
  if (error === null) {
    return null;
  }
  return error === "refused" || error === "timeout" || error === "status" || error === "too_large" || error === "error"
    ? error
    : "unknown";
}
