import type { components } from "./api/schema";
import { canPost } from "./posting.ts";

type Schemas = components["schemas"];
type Call = Schemas["Call"];

// Whether the page offers calls at all (3.29): the installation runs a media server, the page may use microphone and
// camera, which the desktop app lets it only on some systems, and the browser speaks WebRTC.
export function callsOnPage(has: { installation: boolean; devices: boolean; webRtc: boolean }): boolean {
  return has.installation && has.devices && has.webRtc;
}

// What decides whether a conversation offers a call (3.29): its members start one, in a channel in which only certain
// people may post only those, and every member joins one that runs; not in an archived channel and not in one shared with
// another Space. The page must offer calls (callsOnPage).
interface CallPlace {
  membership: Pick<Schemas["ConversationMembership"], "canPost"> | null;
  archivedAt: string | null;
  shared?: unknown;
  call?: Call | null;
}

export function offersCall(conversation: CallPlace, calls: boolean): boolean {
  return (
    calls &&
    conversation.membership !== null &&
    conversation.archivedAt === null &&
    conversation.shared == null &&
    (canPost(conversation) || runningCall(conversation) !== null)
  );
}

// The call that runs in the conversation; a pod of the previous release names none.
export function runningCall(conversation: { call?: Call | null }): Call | null {
  const call = conversation.call ?? null;
  return call !== null && call.endedAt === null ? call : null;
}

// How long a call took, in whole minutes; a call that is still running counts up to `now`.
export function callMinutes(call: Pick<Call, "startedAt" | "endedAt">, now: number): number {
  const end = call.endedAt === null ? now : Date.parse(call.endedAt);
  const length = end - Date.parse(call.startedAt);
  return Number.isFinite(length) && length > 0 ? Math.round(length / 60_000) : 0;
}

// The columns of the grid: as square as the number of tiles allows, at most four next to each other.
export function gridColumns(tiles: number): number {
  return Math.min(4, Math.max(1, Math.ceil(Math.sqrt(tiles))));
}

// Who of the people in a call shows their screen: one at a time, the first one if two started together.
export function sharerOf<T extends { screen: unknown }>(people: readonly T[]): T | null {
  return people.find((person) => person.screen !== null) ?? null;
}

// A call in a direct message rings for whoever is not in it while somebody else is: the one who started it joins
// right away. The page rings once per call (CallRinging).
export function ringsFor(
  conversation: { kind: Schemas["ConversationKind"]; call?: Call | null },
  memberId: string,
  inCall: string | null,
): boolean {
  const call = runningCall(conversation);
  return (
    call !== null &&
    (conversation.kind === "dm" || conversation.kind === "group_dm") &&
    inCall !== call.id &&
    call.present.length > 0 &&
    !call.present.some((member) => member.id === memberId)
  );
}
