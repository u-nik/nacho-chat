import { CALL_SCREEN_SETTLE_MS, CALL_SCREENS_MAX } from "../constants/chat.ts";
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

type Begun = { startedWith?: Schemas["CallStart"] | undefined };

// Whether a call began with somebody's screen (3.29): people watch it, and nobody is rung. A pod of an earlier release
// does not say; the call then counts as an ordinary one.
export function beganWithScreen(call: Begun | null | undefined): boolean {
  return call?.startedWith === "screen";
}

type Published = { isMuted: boolean } | undefined;

// Whether somebody in a call has something on. A screen counts for as long as it is out: the browser may mute one whose
// window is minimized, and whoever stops sharing takes it back.
export function sendsAnything(screen: Published, microphone: Published, camera: Published): boolean {
  return screen !== undefined || [microphone, camera].some((track) => track !== undefined && !track.isMuted);
}

// Whether a call that began with a screen has nothing left to see or hear: nobody in it has a screen, microphone or
// camera on. Whoever is still in it after CALL_QUIET_MS leaves. Any other call goes on in silence, and without the
// connection nobody can be seen to send.
export function fallsQuiet(
  { status, place }: { status: string; place: Begun | null },
  people: readonly { sending: boolean }[],
): boolean {
  return status === "live" && beganWithScreen(place) && !people.some((person) => person.sending);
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

// Who shows their screen, in the order in which this tab saw them begin: a screen keeps its place while others come
// and go.
export function screenOrder(
  before: readonly string[],
  people: readonly { id: string; sharing: boolean }[],
): readonly string[] {
  const sharing = people.filter((person) => person.sharing).map((person) => person.id);
  return [...before.filter((id) => sharing.includes(id)), ...sharing.filter((id) => !before.includes(id))];
}

// Whose screens the call shows: the first ones that began, never more than CALL_SCREENS_MAX, even if a changed client
// sends another one. A screen whose picture has not arrived yet keeps its place and is left out.
export function shownScreens<T extends { id: string; screen: unknown }>(
  people: readonly T[],
  order: readonly string[],
): T[] {
  return order
    .slice(0, CALL_SCREENS_MAX)
    .map((id) => people.find((person) => person.id === id))
    .filter((person): person is T => person !== undefined && person.screen !== null);
}

// Who keeps the person from showing their screen: the others who show theirs, where there is no room for one more.
export function screensInTheWay<T extends { local: boolean; sharing: boolean }>(people: readonly T[]): T[] {
  const others = people.filter((person) => person.sharing && !person.local);
  return others.length >= CALL_SCREENS_MAX ? others : [];
}

// Whether the person takes their screen back: more run than fit, and theirs went out only just now (`sharedFor`, in
// ms). So several who start at the same moment never displace a screen that ran before.
export function takesScreenBack(sharing: number, sharedFor: number): boolean {
  return sharing > CALL_SCREENS_MAX && sharedFor < CALL_SCREEN_SETTLE_MS;
}

type Screen = { id: string; local: boolean };

// Which screens stand large, next to each other, and which small with the people. The one the person chose is large
// alone; otherwise those of the others are, in a narrow call only the first. One's own stays small: the person has it
// in front of them, and large it would show itself in itself.
export function arrangeScreens<T extends Screen>(
  screens: readonly T[],
  chosen: string | null,
  narrow: boolean,
): { large: T[]; small: T[] } {
  const large = screens.some((screen) => screen.id === chosen)
    ? screens.filter((screen) => screen.id === chosen)
    : screens.filter((screen) => !screen.local).slice(0, narrow ? 1 : CALL_SCREENS_MAX);
  return { large, small: screens.filter((screen) => !large.includes(screen)) };
}

// The choice as long as it says something: not once the chosen screen has stopped, nor where it is large without it, as
// after the other one has stopped. The next one to begin would come small otherwise.
export function keptChoice<T extends Screen>(screens: readonly T[], chosen: string | null): string | null {
  const byItself = arrangeScreens(screens, null, false).large;
  const largeAnyway = byItself.length === 1 && byItself[0]?.id === chosen;
  return largeAnyway || !screens.some((screen) => screen.id === chosen) ? null : chosen;
}

// What a click on a screen does: it makes the screen large ("enlarge") or takes it back ("shrink"), and `chosen` is the
// choice after it. Null where a click changes nothing, as on the only screen there is.
export function screenClick<T extends Screen>(
  screens: readonly T[],
  chosen: string | null,
  narrow: boolean,
  id: string,
): { chosen: string | null; action: "enlarge" | "shrink" } | null {
  const now = arrangeScreens(screens, chosen, narrow);
  const byItself = arrangeScreens(screens, null, narrow).large.map((screen) => screen.id);
  const alone = (other: string) => byItself.length === 1 && byItself[0] === other;
  if (now.small.some((screen) => screen.id === id)) {
    return { chosen: alone(id) ? null : id, action: "enlarge" };
  }
  if (now.large.length > 1) {
    return { chosen: id, action: "enlarge" };
  }
  if (!alone(id)) {
    return { chosen: null, action: "shrink" };
  }
  // The large one of two in a narrow call: they change places.
  const other = now.small.find((screen) => !screen.local);
  return other === undefined ? null : { chosen: other.id, action: "shrink" };
}

// A call in a direct message rings for whoever is not in it while somebody else is: the one who started it joins
// right away. A call that began with a screen rings for nobody. The page rings once per call (CallRinging).
export function ringsFor(
  conversation: { kind: Schemas["ConversationKind"]; call?: Call | null },
  memberId: string,
  inCall: string | null,
): boolean {
  const call = runningCall(conversation);
  return (
    call !== null &&
    !beganWithScreen(call) &&
    (conversation.kind === "dm" || conversation.kind === "group_dm") &&
    inCall !== call.id &&
    call.present.length > 0 &&
    !call.present.some((member) => member.id === memberId)
  );
}
