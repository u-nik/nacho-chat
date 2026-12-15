import { INVITATION_TOKEN_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import { dayStart } from "./search.ts";

type Schemas = components["schemas"];

const TOKEN_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${INVITATION_TOKEN_LENGTH}}$`);

// A truncated or corrupted link is not sent to the API in the first place.
export function isInvitationToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export type GuestChannel = Pick<Schemas["Conversation"], "id" | "name" | "kind" | "isMain" | "archivedAt">;

// The channels a guest can be invited into: those the inviting person sees (their own and the public ones of the
// Space) whose name contains `query`, by name. The main channel never has guests, and an archived one takes in nobody.
export function guestChannelChoices(
  own: readonly GuestChannel[],
  browsed: readonly GuestChannel[],
  query: string,
  locale: string,
): GuestChannel[] {
  const wanted = query.trim().toLowerCase();
  const found = new Map<string, GuestChannel>();
  for (const channel of [...own, ...browsed]) {
    if (
      isChannel(channel) &&
      !channel.isMain &&
      channel.archivedAt === null &&
      channel.name.toLowerCase().includes(wanted) &&
      !found.has(channel.id)
    ) {
      found.set(channel.id, channel);
    }
  }
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return [...found.values()].sort((left, right) => collator.compare(left.name, right.name));
}

// "Guest until" is a day in the person's calendar, inclusive: the membership ends at the start of the following one.
// Empty means no end; a day that does not exist or has passed is `invalid`, as on the server, which wants a time in the
// future.
export function guestUntilProblem(day: string, now: Date): "invalid" | null {
  if (day === "") {
    return null;
  }
  const end = dayStart(day, 1);
  return end === null || end.getTime() <= now.getTime() ? "invalid" : null;
}

// A day in the person's calendar as a date field holds it (YYYY-MM-DD): the earliest "guest until".
export function calendarDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

// The last day on which a guest still has access, for display: the end itself is the first moment without it.
export function guestLastDay(guestUntil: string): string {
  const end = new Date(guestUntil);
  return Number.isNaN(end.getTime()) ? guestUntil : new Date(end.getTime() - 1).toISOString();
}

export interface EmailInvitationDraft {
  // Without whitespace at the edges.
  email: string;
  role: Schemas["InvitedRole"];
  channelIds: readonly string[];
  // A day (YYYY-MM-DD) or empty; see `guestUntilProblem`.
  until: string;
}

// Whether the server stored the invitation it was asked for. A pod of the previous release knows no guests: it
// ignores the role and the channels and answers with an invitation as a member, which would let the person into the
// whole Space (specification, section 9). Whoever asked for a guest takes such an invitation back.
export function storedAsAsked(
  asked: Pick<Schemas["InvitationCreate"], "role">,
  stored: { role?: Schemas["InvitedRole"] },
): boolean {
  return asked.role !== "guest" || stored.role === "guest";
}

// What "Invite" sends. A member invitation stays as it was before guests: the server takes `member` without a value.
export function emailInvitation(draft: EmailInvitationDraft): Schemas["InvitationCreate"] {
  if (draft.role !== "guest") {
    return { kind: "email", email: draft.email };
  }
  const end = draft.until === "" ? null : dayStart(draft.until, 1);
  return {
    kind: "email",
    email: draft.email,
    role: "guest",
    channelIds: [...draft.channelIds],
    ...(end === null ? {} : { guestUntil: end.toISOString() }),
  };
}
