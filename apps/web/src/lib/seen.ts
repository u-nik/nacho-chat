import type { components } from "./api/schema";

type Conversation = components["schemas"]["Conversation"];
type MemberRef = components["schemas"]["MemberRef"];
type Message = components["schemas"]["Message"];

type SeenIn = Pick<Conversation, "participants" | "membership">;

// What the mark at the right edge of one's own message says (docs/specification.md 3.13): the server has it, the other
// person has seen it, everybody in the group has. "none": no mark, and its place stays free for one.
export type SeenMark = "none" | "sent" | "seen" | "everybody";

// The others whose seeing counts: bots see nothing.
function peopleIn(conversation: SeenIn, ownMemberId: string): MemberRef[] {
  return conversation.participants.filter(
    (participant) => participant.id !== ownMemberId && participant.kind === "person",
  );
}

// Whether a message there says by whom it was seen so far: in a group, where the eye alone waits for everybody.
export function namesWhoHasSeen(conversation: SeenIn, ownMemberId: string): boolean {
  return conversation.membership?.seen !== undefined && peopleIn(conversation, ownMemberId).length > 1;
}

// Up to which of the person's own messages all the others have seen them, 0 without any; null where nobody learns it
// (a channel, the chat with oneself, switched off). Nobody waits for those who are gone, unless nobody else is left.
// Whoever does not share it has seen nothing as far as anybody knows.
export function seenByEverybody(conversation: SeenIn, ownMemberId: string): number | null {
  const seen = conversation.membership?.seen;
  if (seen === undefined) {
    return null;
  }
  const people = peopleIn(conversation, ownMemberId);
  const active = people.filter((person) => person.status === "active");
  const awaited = active.length > 0 ? active : people;
  const reached = new Map(seen.others.map((entry) => [entry.memberId, entry.lastSeenSeq]));
  return awaited.length === 0 ? 0 : Math.min(...awaited.map((person) => reached.get(person.id) ?? 0));
}

// Who has seen the message at this place of the history so far, in the order of the participants.
export function seenBy(conversation: SeenIn, ownMemberId: string, seq: number): MemberRef[] {
  const reached = new Map(
    (conversation.membership?.seen?.others ?? []).map((entry) => [entry.memberId, entry.lastSeenSeq]),
  );
  return peopleIn(conversation, ownMemberId).filter((person) => (reached.get(person.id) ?? 0) >= seq);
}

// Where the marks stand in the loaded section of a history, by the ID of the message: the eye at the newest message of
// the person's own that all the others have seen, the check mark at their newest one, unless the eye is there. Never
// more than these two. A section that ends before the message a mark belongs to has none in its place.
export function seenMarks(
  messages: readonly Pick<Message, "id" | "seq" | "author" | "deletedAt">[],
  ownMemberId: string,
  seenSeq: number,
  atEnd: boolean,
): { sent: string | null; seen: string | null } {
  const own = messages.filter((message) => message.author.id === ownMemberId && message.deletedAt === null);
  const newest = atEnd ? own.at(-1) : undefined;
  const complete = atEnd || (messages.at(-1)?.seq ?? 0) >= seenSeq;
  const seen = complete ? own.findLast((message) => message.seq <= seenSeq) : undefined;
  return { sent: newest?.id === seen?.id ? null : (newest?.id ?? null), seen: seen?.id ?? null };
}

// The newest loaded message of somebody else: seeing one's own tells nobody anything.
export function lastOfOthers(messages: readonly Pick<Message, "seq" | "author">[], ownMemberId: string): number {
  return messages.findLast((message) => message.author.id !== ownMemberId)?.seq ?? 0;
}
