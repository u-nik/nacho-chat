import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import { can, type Standing } from "./permissions.ts";
import { isInUse } from "./spaces.ts";
import { trimSpace } from "./text.ts";

type Schemas = components["schemas"];
type Conversation = Schemas["Conversation"];
type Space = Schemas["Space"];

// Channels shared between two Spaces (docs/specification.md 3.27). Only whoever may share channels invites, accepts and
// ends.

// The copy a Space got by accepting an invitation, not the channel that was shared: only whoever may share channels
// adds people there, and it stays private.
export function isSharedCopy(conversation: Partial<Pick<Conversation, "shared">>): boolean {
  return conversation.shared?.origin === false;
}

// What a channel's settings offer about sharing. `invite`: the channel is not shared, an invitation link connects it;
// `shared`: the connection, which either Space can end; `absent`: nothing, for whoever may not share channels, a direct
// message, the main channel, an archived one or one in which only certain people may post, and with a server of the
// previous release, which does not share (`shared` missing).
export type SharingOffer = "invite" | "shared" | "absent";

export function sharingOffer(
  space: Standing,
  conversation: Pick<Conversation, "kind" | "isMain" | "archivedAt"> &
    Partial<Pick<Conversation, "shared" | "postingRestricted">>,
): SharingOffer {
  if (!can(space, "channels.share") || !isChannel(conversation) || conversation.shared === undefined) {
    return "absent";
  }
  if (conversation.shared !== null) {
    return "shared";
  }
  const closed = conversation.isMain || conversation.archivedAt !== null || conversation.postingRestricted === true;
  return closed ? "absent" : "invite";
}

// The Spaces in which the person may accept an invitation into a channel: those where they may share channels and
// that are not being deleted, by name. Whether one of them is the inviting Space itself only the server knows
// (`invitation_gone`).
export function acceptingSpaces(spaces: readonly Space[], locale: string): Space[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return spaces
    .filter((space) => can(space, "channels.share") && isInUse(space))
    .sort((left, right) => collator.compare(left.name, right.name));
}

// Who of the people chosen joins besides whoever accepts: at most as many as one request takes, oneself left out.
export function sharedChannelCreate(
  token: string,
  name: string,
  memberIds: readonly string[],
  ownMemberId: string,
): Schemas["SharedChannelCreate"] {
  const others = [...new Set(memberIds)].filter((id) => id !== ownMemberId);
  return { token, name: trimSpace(name), memberIds: others.slice(0, LIMITS.sharedChannelPeoplePerRequest) };
}

// The people who were left out on accepting because they take part through the other Space, by the names the form
// knows them by; whoever it does not know is dropped.
export function skippedNames(
  skippedMemberIds: readonly string[],
  chosen: readonly { id: string; name: string }[],
): string[] {
  const byId = new Map(chosen.map((member) => [member.id, member.name]));
  return skippedMemberIds.flatMap((id) => {
    const name = byId.get(id);
    return name === undefined ? [] : [name];
  });
}
