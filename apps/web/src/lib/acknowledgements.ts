import type { components } from "./api/schema";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type Acknowledgement = Schemas["MessageAcknowledgement"];

// Only a response from the server says whether the person has acknowledged; an event goes to everyone and leaves this
// open. What is open keeps its previous value.
function keepOwn(known: Acknowledgement | null, next: Acknowledgement | null): Acknowledgement | null {
  if (known === null || next === null) {
    return next ?? known;
  }
  return next.acknowledged === undefined ? { ...known, count: next.count } : next;
}

// The priority of a message and that it asks to be acknowledged never change: a copy without them comes from a pod of
// the previous release. A deleted message has neither.
export function keepMarks(current: Pick<Message, "priority" | "acknowledgement">, next: Message): Message {
  if (next.deletedAt !== null) {
    return next;
  }
  const priority = next.priority ?? current.priority ?? null;
  const acknowledgement = keepOwn(current.acknowledgement ?? null, next.acknowledgement ?? null);
  return priority === (next.priority ?? null) && acknowledgement === (next.acknowledgement ?? null)
    ? next
    : { ...next, priority, acknowledgement };
}

// An event about the person's own acknowledgement, perhaps given on another device, settles whether they have given it.
export function withOwnAcknowledgement(
  message: Message,
  change: Schemas["AcknowledgementChange"] | undefined,
  ownMemberId: string | null,
): Message {
  if (change === undefined || change.memberId !== ownMemberId || message.acknowledgement == null) {
    return message;
  }
  const { count } = message.acknowledgement;
  const { added, acknowledgedAt } = change;
  return {
    ...message,
    acknowledgement: {
      count,
      acknowledged: added,
      ...(added && acknowledgedAt !== undefined ? { acknowledgedAt } : {}),
    },
  };
}

// The person has acknowledged the message or taken that back, and the server has said so (`answered`). Somebody else's
// acknowledgement may have overtaken the answer and the event for it: the number is that of the message then, and only
// what the person did is missing. The number is never counted here: the event brings it, and nobody can tell whether the
// one that is shown already includes the person.
export function answeredAcknowledgement(
  message: Message,
  { acknowledged, acknowledgedAt }: Omit<Acknowledgement, "count">,
): Message {
  const { acknowledgement } = message;
  if (acknowledgement == null || acknowledged === undefined || acknowledgement.acknowledged === acknowledged) {
    return message;
  }
  return {
    ...message,
    acknowledgement: {
      count: acknowledgement.count,
      acknowledged,
      ...(acknowledgedAt !== undefined && { acknowledgedAt }),
    },
  };
}

// How many milliseconds are left to take an acknowledgement back; 0: it stays. One without a readable time can be tried:
// the server decides.
export function undoLeft(acknowledgedAt: string | undefined, now: Date, minutes: number): number {
  const given = acknowledgedAt === undefined ? Number.NaN : Date.parse(acknowledgedAt);
  const whole = minutes * 60_000;
  return Number.isNaN(given) ? whole : Math.min(Math.max(given + whole - now.getTime(), 0), whole);
}

// Whether somebody acknowledged a message before its text was changed last: what they confirmed read differently.
export function isBeforeEdit(acknowledgedAt: string, editedAt: string | null): boolean {
  return editedAt !== null && Date.parse(acknowledgedAt) < Date.parse(editedAt);
}
