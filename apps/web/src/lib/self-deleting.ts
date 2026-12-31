import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type Conversation = Schemas["Conversation"];
type Space = Schemas["Space"];
type OpeningCount = Schemas["MessageOpeningCount"];

// Self-deleting messages (specification 3.7): who sends them where, who opens them, and how the time left is shown.

export function isSelfDeleting(message: Pick<Message, "selfDeleting">): boolean {
  return message.selfDeleting != null;
}

// Whether the composer offers one: where the Space allows it, and not in a thread, in a direct message without anybody
// who could open it (with oneself, with bots alone), or where the message would be copied into another Space.
export function offersSelfDeleting(
  space: { settings: Partial<Space["settings"]>; membership: { memberId: string } },
  conversation: Pick<Conversation, "kind" | "participants"> & Partial<Pick<Conversation, "shared">>,
  inThread: boolean,
): boolean {
  const reachable =
    isChannel(conversation) ||
    conversation.participants.some(
      ({ id, kind, status }) => id !== space.membership.memberId && kind === "person" && status === "active",
    );
  return space.settings.selfDeletingMessages === true && !inThread && reachable && conversation.shared == null;
}

// What the person is to the message: its author, somebody who may open it, or somebody who was not there when it was
// sent. The server decides; this only says beforehand what it will say.
export type ReaderStanding = "author" | "reader" | "outsider";

export function standingTo(
  message: Pick<Message, "createdAt"> & { author: { id: string } },
  conversation: { membership: { joinedAt: string } | null },
  ownMemberId: string,
): ReaderStanding {
  if (message.author.id === ownMemberId) {
    return "author";
  }
  const { membership } = conversation;
  return membership !== null && Date.parse(membership.joinedAt) <= Date.parse(message.createdAt)
    ? "reader"
    : "outsider";
}

// How many have opened a message, after an event says so. Two events can arrive the wrong way round: the number only grows.
export function laterCount(known: OpeningCount, told: OpeningCount): OpeningCount {
  return known.opened > told.opened ? known : { ...known, ...told };
}

// A time in the largest unit that says enough about it: seconds within the last minute, then minutes, then hours.
export type TimeLeft =
  | { unit: "seconds"; count: number }
  | { unit: "minutes"; count: number }
  | { unit: "hours"; count: number; minutes: number };

const SECOND = 1000;
const MINUTE = 60 * SECOND;

// Rounded up, so that no time left is shown as none.
export function timeLeft(ms: number): TimeLeft {
  const seconds = Math.ceil(Math.max(ms, 0) / SECOND);
  if (seconds < 60) {
    return { unit: "seconds", count: seconds };
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) {
    return { unit: "minutes", count: minutes };
  }
  return { unit: "hours", count: Math.floor(minutes / 60), minutes: minutes % 60 };
}

// After how long `timeLeft` says something else; 0 once the time is over.
export function nextTick(ms: number): number {
  if (ms <= 0) {
    return 0;
  }
  const step = ms <= MINUTE ? SECOND : MINUTE;
  return Math.ceil(ms) % step || step;
}
