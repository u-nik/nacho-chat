import type { components } from "./api/schema";
import { canManageChannels } from "./permissions.ts";

type Schemas = components["schemas"];
type MemberRef = Schemas["MemberRef"];
type Role = Schemas["Role"];

// Who may post in a channel in which only certain people may (docs/specification.md 3.5). The server decides it for each
// reader; a server of the previous release restricts nothing and says nothing. For whoever does not belong to the
// conversation it says nothing either: their role decides what they may do there.
interface Read {
  membership: { canPost?: boolean; canReply?: boolean } | null;
}

// Whether the person may write into the conversation itself, start a call there and change its pins and links.
export function canPost(conversation: Read): boolean {
  return conversation.membership?.canPost !== false;
}

// The same for a channel the person may also look at from outside: there their role decides.
export function canPostAs(role: Role, conversation: Read & { postingRestricted?: boolean }): boolean {
  return conversation.membership === null
    ? conversation.postingRestricted !== true || canManageChannels(role)
    : canPost(conversation);
}

// Whether the person may reply in its threads; whoever may post always may.
export function canReply(conversation: Read): boolean {
  return canPost(conversation) || conversation.membership?.canReply !== false;
}

// Whether the place still has a composer: the conversation's own, or that of a thread in it. Without the conversation
// (deleted, left, removed) and in an archived one there is none.
export function hasComposer(
  conversation: (Read & { archivedAt: string | null }) | undefined,
  inThread: boolean,
): boolean {
  return (
    conversation !== undefined &&
    conversation.membership !== null &&
    conversation.archivedAt === null &&
    (inThread ? canReply(conversation) : canPost(conversation))
  );
}

// How many names stand where the composer would be; whoever wants all of them opens the channel's settings.
const NAMED = 5;

// Whom to name as those who may post, in the order the server lists them: only who is still active. `more`: there are
// others besides.
export function namedPosters(
  posters: readonly { member: Pick<MemberRef, "id" | "name" | "status"> }[],
  hasNextPage: boolean,
): { names: string[]; more: boolean } {
  const active = posters.filter(({ member }) => member.status === "active");
  return { names: active.slice(0, NAMED).map(({ member }) => member.name), more: active.length > NAMED || hasNextPage };
}
