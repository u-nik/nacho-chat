import type { components } from "./api/schema";

export type MessagePriority = components["schemas"]["MessagePriority"];

// The levels that stand out, the stronger one last (specification 3.7). A message without one is a standard message.
export const PRIORITIES = ["important", "urgent"] as const satisfies readonly MessagePriority[];

// The level a message is shown with; null: nothing marks it. A server of a later release may know levels this client does
// not, one of the previous release sends none: both show as standard.
export function shownPriority(value: unknown): MessagePriority | null {
  return PRIORITIES.find((priority) => priority === value) ?? null;
}

// What a message is marked with as it goes out: its priority and whether it asks everybody to acknowledge it.
export interface MessageMarks {
  priority: MessagePriority | null;
  acknowledgementRequested: boolean;
  // The person ticked the request themselves: it stays when they leave "Urgent", which ticks one on its own.
  ticked?: true;
}

export const NO_MARKS: MessageMarks = { priority: null, acknowledgementRequested: false };

export function isMarked(marks: MessageMarks): boolean {
  return marks.priority !== null || marks.acknowledgementRequested;
}

// An urgent message asks to be acknowledged unless the person unticks that; the choice of another level takes the
// request that came with "Urgent" along again. Where nobody could acknowledge the message (`asks`), it asks nobody.
export function withPriority(marks: MessageMarks, priority: MessagePriority | null, asks: boolean): MessageMarks {
  if (priority === marks.priority) {
    return marks;
  }
  if (priority === "urgent") {
    return { ...withRequest({ ...marks, priority }, marks.acknowledgementRequested), acknowledgementRequested: asks };
  }
  return withRequest(
    { ...marks, priority },
    marks.priority === "urgent" ? marks.ticked === true : marks.acknowledgementRequested,
  );
}

// The person ticks the request to acknowledge the message, or unticks it.
export function withRequest({ priority }: MessageMarks, requested: boolean): MessageMarks {
  return { priority, acknowledgementRequested: requested, ...(requested && { ticked: true }) };
}

// The marks of a message that deletes itself: it asks nobody to acknowledge it, because opening it says as much.
export function withoutRequest(marks: MessageMarks): MessageMarks {
  return marks.acknowledgementRequested ? { priority: marks.priority, acknowledgementRequested: false } : marks;
}

// The marks as a request to the server names them: only what is chosen.
export function sentMarks(marks: MessageMarks): { priority?: MessagePriority; acknowledgementRequested?: true } {
  return {
    ...(marks.priority !== null && { priority: marks.priority }),
    ...(marks.acknowledgementRequested && { acknowledgementRequested: true }),
  };
}
