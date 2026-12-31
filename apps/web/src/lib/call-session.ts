import type { Participant, Room, Track } from "livekit-client";
import { create } from "zustand";
import { CALL_QUIET_MS, CALL_SCREEN_RETURN_MS } from "@/constants/chat";
import { api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { beganWithScreen, fallsQuiet, screenOrder, screensInTheWay, sendsAnything, takesScreenBack } from "@/lib/calls";
import { allowDevices } from "@/lib/desktop";
import { captureScreen, choseNoScreen, isOff, sendCapture, stopCapture } from "@/lib/screen-capture";

const TOKENS_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/calls/{callId}/tokens" satisfies keyof paths;

type LiveKit = typeof import("livekit-client");

// The devices a person chooses between in a call.
export const CALL_DEVICES = ["audioinput", "videoinput", "audiooutput"] as const;
export type CallDevice = (typeof CALL_DEVICES)[number];

// The call the person is in: the Space's slug leads back to its conversation.
export interface CallPlace {
  spaceId: string;
  slug: string;
  conversationId: string;
  callId: string;
  // With what the call began (beganWithScreen): whoever joins one that began with a screen watches it, without a
  // microphone.
  startedWith: "voice" | "screen";
  // The conversation's name for the compact view while the person reads elsewhere.
  title: string;
}

// Somebody in the call, the person themselves first. `id` is their member ID: the server names it in the token.
export interface CallPerson {
  id: string;
  name: string;
  local: boolean;
  speaking: boolean;
  microphone: boolean;
  camera: Track | null;
  // Whether they send anything, also before it has arrived: a screen, the microphone or the camera.
  sending: boolean;
  // Whether they show their screen; its picture may arrive a moment later.
  sharing: boolean;
  screen: Track | null;
  // The sound that comes with the screen of somebody else, if it has any, and whether the person muted it for themselves.
  screenSound: "on" | "muted" | null;
}

export type CallStatus = "idle" | "joining" | "live" | "reconnecting";

// Why the person is no longer in the call, if they did not leave themselves. "quiet": there was nothing left to see or
// hear (fallsQuiet).
export type CallEnd = "removed" | "ended" | "lost" | "quiet";

interface CallState {
  status: CallStatus;
  place: CallPlace | null;
  people: CallPerson[];
  // Who shows their screen, in the order in which they began (screenOrder).
  screens: readonly string[];
  // Why the person's own screen went off without them, until the view has said so. "taken_back": others began at the same
  // moment (takesScreenBack). "lost": it did not get out again after a long outage.
  screenGone: "taken_back" | "lost" | null;
  microphone: boolean;
  camera: boolean;
  screen: boolean;
  // The browser plays no sound until the person allows it with a click.
  audioBlocked: boolean;
  devices: Record<CallDevice, MediaDeviceInfo[]>;
  chosen: Partial<Record<CallDevice, string>>;
  end: CallEnd | null;
  // A call the person chose to join from outside the page (the notification's "Join"): the view of its conversation
  // joins it once it shows the call.
  wanted: string | null;
}

const NO_DEVICES: Record<CallDevice, MediaDeviceInfo[]> = { audioinput: [], videoinput: [], audiooutput: [] };

const IDLE = {
  status: "idle",
  place: null,
  people: [],
  screens: [],
  screenGone: null,
  microphone: false,
  camera: false,
  screen: false,
  audioBlocked: false,
  devices: NO_DEVICES,
  chosen: {},
} satisfies Omit<CallState, "end" | "wanted">;

// The one call of this tab. The media server's library loads with the first call (5.15): whoever never calls never
// loads it.
export const useCallStore = create<CallState>(() => ({ ...IDLE, end: null, wanted: null }));

// Something the person wanted in the call did not work; the view says what. "refused": the person said no to the
// desktop app's question for microphone and camera, which comes again.
export type CallProblemReason = "microphone" | "camera" | "refused" | "screen" | "screen_taken" | "device";

export class CallProblem extends Error {
  readonly reason: CallProblemReason;
  // For `screen_taken`: who show their screens.
  readonly by: readonly string[];

  constructor(reason: CallProblemReason, by: readonly string[] = []) {
    super(reason);
    this.name = "CallProblem";
    this.reason = reason;
    this.by = by;
  }
}

interface Brought {
  // Null while the browser asks for it.
  stream: MediaStream | null;
}

let kit: LiveKit | null = null;
let room: Room | null = null;
// Counts the attempts: an answer that arrives after the person left or joined another call is dropped.
let attempt = 0;
// Counts how often the desktop app's window was closed (closeCall).
let closings = 0;
// The room in which the person is about to show their screen: from the browser's question until it is out.
let choosingFor: Room | null = null;
// The questions for microphone or camera that the browser or the desktop app may be asking in this call (open).
const openings = new Set<symbol>();
// The screen for a call the person is not in yet (bringScreen): from the click until they join it.
let brought: Brought | null = null;
// Runs while the call has nothing to see or hear.
let quietTimer: ReturnType<typeof setTimeout> | null = null;
// Runs after an outage, while the person's screen may still get out again.
let returnTimer: ReturnType<typeof setTimeout> | null = null;
// What the person shows, from their choice until the screen is off again.
let capture: MediaStream | null = null;
// When their screen went out (performance.now()), or once more after a long outage; null until the media server has it.
let sharedAt: number | null = null;
// Whose screens the person hears nothing of, for as long as they are in the call.
const mutedScreens = new Set<string>();

function loadKit(): Promise<LiveKit> {
  return kit === null
    ? import("livekit-client").then((loaded) => {
        kit = loaded;
        return loaded;
      })
    : Promise.resolve(kit);
}

function personOf(lk: LiveKit, participant: Participant, local: boolean): CallPerson {
  const camera = participant.getTrackPublication(lk.Track.Source.Camera);
  const screen = participant.getTrackPublication(lk.Track.Source.ScreenShare);
  const sound = participant.getTrackPublication(lk.Track.Source.ScreenShareAudio);
  const microphone = participant.getTrackPublication(lk.Track.Source.Microphone);
  // Also while it is muted (sendsAnything).
  const sharing = screen !== undefined;
  const speaks = microphone !== undefined && !microphone.isMuted;
  return {
    id: participant.identity,
    name: participant.name === undefined || participant.name === "" ? participant.identity : participant.name,
    local,
    speaking: participant.isSpeaking,
    microphone: speaks && microphone.track !== undefined,
    camera: camera?.track !== undefined && !camera.isMuted ? camera.track : null,
    sending: sendsAnything(screen, microphone, camera),
    sharing,
    screen: screen?.track !== undefined && !screen.isMuted ? screen.track : null,
    screenSound:
      local || !sharing || sound === undefined || sound.isMuted
        ? null
        : mutedScreens.has(participant.identity)
          ? "muted"
          : "on",
  };
}

// What the room shows now: whoever is in it and what the person sends.
function refresh(): void {
  if (room === null || kit === null) {
    return;
  }
  const lk = kit;
  // The media server has not said yet who the person is.
  if (room.state === lk.ConnectionState.Connecting) {
    return;
  }
  const local = room.localParticipant;
  const people = [
    personOf(lk, local, true),
    ...[...room.remoteParticipants.values()].map((p) => personOf(lk, p, false)),
  ];
  const screens = screenOrder(useCallStore.getState().screens, people);
  useCallStore.setState({
    people,
    screens,
    microphone: local.isMicrophoneEnabled,
    camera: local.isCameraEnabled,
    screen: local.isScreenShareEnabled,
    audioBlocked: !room.canPlaybackAudio,
  });
  // Not `status`: it stays "live" where only the way to hear of others' screens is gone for a moment.
  const connected = room.state === lk.ConnectionState.Connected;
  if (!connected || !fallsQuiet(useCallStore.getState().place, people)) {
    forgetQuiet();
  } else if (quietTimer === null) {
    quietTimer = setTimeout(leaveQuiet, CALL_QUIET_MS);
  }
  if (
    local.isScreenShareEnabled &&
    sharedAt !== null &&
    takesScreenBack(screens.length, performance.now() - sharedAt)
  ) {
    useCallStore.setState({ screenGone: "taken_back" });
    // The capture is off either way.
    endScreen(room, lk).catch(() => {});
  }
}

function forgetQuiet(): void {
  if (quietTimer !== null) {
    clearTimeout(quietTimer);
  }
  quietTimer = null;
}

function leaveQuiet(): void {
  // Whoever is choosing a screen, or is being asked for a device, is about to send.
  const waits = choosingFor === room || openings.size > 0;
  quietTimer = waits ? setTimeout(leaveQuiet, CALL_QUIET_MS) : null;
  if (!waits) {
    void leave("quiet");
  }
}

function forgetReturn(): void {
  if (returnTimer !== null) {
    clearTimeout(returnTimer);
  }
  returnTimer = null;
}

// After a full reconnect LiveKit sends the screen again. If that fails, it says so to nobody, and the browser goes on
// capturing what no one sees. If the connection is gone once more, the next reconnect asks again.
function missScreen(own: Room, lk: LiveKit): void {
  returnTimer = null;
  // If the picture ended before it was out again, nothing has told that its sound is.
  takeBackOff(own, lk).catch(() => {});
  const sent = own.localParticipant.getTrackPublication(lk.Track.Source.ScreenShare) !== undefined;
  if (
    room === own &&
    own.state === lk.ConnectionState.Connected &&
    choosingFor !== own &&
    capture !== null &&
    !isOff(capture) &&
    !sent
  ) {
    useCallStore.setState({ screenGone: "lost" });
    endScreen(own, lk).catch(() => {});
  }
}

async function refreshDevices(): Promise<void> {
  if (room === null || kit === null) {
    return;
  }
  const current = room;
  const devices = { ...NO_DEVICES };
  for (const kind of CALL_DEVICES) {
    if (kind === "audiooutput" && !kit.supportsAudioOutputSelection()) {
      continue;
    }
    try {
      devices[kind] = await kit.Room.getLocalDevices(kind, false);
    } catch {
      // Without the list, the default device is used.
    }
  }
  if (room !== current) {
    return;
  }
  const chosen: Partial<Record<CallDevice, string>> = {};
  for (const kind of CALL_DEVICES) {
    const id = current.getActiveDevice(kind);
    if (id !== undefined) {
      chosen[kind] = id;
    }
  }
  useCallStore.setState({ devices, chosen });
}

// The others' voices play through elements of their own outside React: they go on while the person reads elsewhere.
function play(track: Track): void {
  if (track.kind === "audio") {
    const element = track.attach();
    element.dataset.callAudio = "";
    document.body.append(element);
  }
}

function silence(track: Track): void {
  if (track.kind === "audio") {
    for (const element of track.detach()) {
      element.remove();
    }
  }
}

function endOf(lk: LiveKit, reason: number | undefined): CallEnd | null {
  switch (reason) {
    case lk.DisconnectReason.CLIENT_INITIATED:
      return null;
    case lk.DisconnectReason.PARTICIPANT_REMOVED:
      return "removed";
    case lk.DisconnectReason.ROOM_DELETED:
    case lk.DisconnectReason.ROOM_CLOSED:
      return "ended";
    default:
      return "lost";
  }
}

function wire(lk: LiveKit, next: Room): void {
  const { RoomEvent } = lk;
  // Before `refresh` runs for the same event. After a full reconnect LiveKit sends the screen again: others may have taken
  // its place meanwhile, so it counts as one that has just begun.
  next.on(RoomEvent.LocalTrackPublished, (publication) => {
    if (room !== next) {
      return;
    }
    if (publication.source === lk.Track.Source.ScreenShare && shows(publication.track)) {
      sharedAt = performance.now();
    }
    takeBackOff(next, lk).catch(() => {});
  });
  // LiveKit takes back only what has ended itself: the sound of a screen would go on without the picture.
  next.on(RoomEvent.LocalTrackUnpublished, () => {
    if (room === next) {
      takeBackOff(next, lk).catch(() => {});
    }
  });
  for (const event of [
    RoomEvent.ParticipantConnected,
    RoomEvent.ParticipantDisconnected,
    RoomEvent.TrackPublished,
    RoomEvent.TrackUnpublished,
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ActiveSpeakersChanged,
    RoomEvent.ParticipantNameChanged,
    RoomEvent.AudioPlaybackStatusChanged,
    RoomEvent.ConnectionStateChanged,
  ] as const) {
    next.on(event, () => {
      if (room === next) {
        refresh();
      }
    });
  }
  next.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    play(track);
    if (room === next) {
      hearScreen(next, lk, participant.identity);
      refresh();
    }
  });
  next.on(RoomEvent.TrackUnsubscribed, (track) => {
    silence(track);
    if (room === next) {
      refresh();
    }
  });
  next.on(RoomEvent.MediaDevicesChanged, () => void refreshDevices());
  next.on(RoomEvent.ActiveDeviceChanged, () => void refreshDevices());
  next.on(RoomEvent.Reconnecting, () => {
    if (room === next) {
      useCallStore.setState({ status: "reconnecting" });
    }
  });
  next.on(RoomEvent.Reconnected, () => {
    if (room === next) {
      useCallStore.setState({ status: "live" });
      forgetReturn();
      returnTimer = setTimeout(() => missScreen(next, lk), CALL_SCREEN_RETURN_MS);
      refresh();
    }
  });
  next.on(RoomEvent.Disconnected, (reason) => {
    if (room !== next) {
      return;
    }
    forgetRoom();
    useCallStore.setState({ ...IDLE, end: endOf(lk, reason) });
  });
}

// The person is in no call any more: nothing of it sounds, and their screen is off at once.
function forgetRoom(): void {
  attempt += 1;
  room = null;
  silenceAll();
  dropCapture();
  forgetQuiet();
  forgetReturn();
  openings.clear();
  mutedScreens.clear();
}

function dropCapture(): void {
  if (capture !== null) {
    stopCapture(capture);
  }
  capture = null;
  sharedAt = null;
}

function silenceAll(): void {
  for (const element of document.querySelectorAll("[data-call-audio]")) {
    element.remove();
  }
}

// Joins a call: the server checks whether the person may and hands out a short-lived token (3.29), the media server
// takes it. The microphone is on from the start; without permission for it the person listens. In a call that began with
// a screen it stays off, and the browser asks for nothing; so it does for whoever comes with their own screen (`stream`,
// bringScreen). Leaves the call the person is in first. Throws what went wrong; the call is then left again, unless only
// the screen did not go out.
export async function joinCall(place: CallPlace, stream: MediaStream | null = null): Promise<void> {
  const state = useCallStore.getState();
  if (stream === null) {
    forgetBrought();
    if (state.place?.callId === place.callId && state.status !== "idle") {
      return;
    }
  }
  const left = leave();
  const mine = attempt;
  // From here on, the screen goes off with the call.
  capture = stream;
  try {
    await left;
    // The person left again, joined another call or closed the window in the meantime.
    if (mine !== attempt) {
      return;
    }
    useCallStore.setState({ ...IDLE, status: "joining", place, end: null });
    const [{ data }, lk] = await Promise.all([
      api.POST(TOKENS_PATH, {
        params: { path: { spaceId: place.spaceId, conversationId: place.conversationId, callId: place.callId } },
      }),
      loadKit(),
    ]);
    if (mine !== attempt || data === undefined) {
      return;
    }
    // In the pixels of the display: in CSS pixels, a screen arrives in half its size on one of high density, and small
    // text on it is blurred.
    const next = new lk.Room({ adaptiveStream: { pixelDensity: "screen" }, dynacast: true });
    wire(lk, next);
    room = next;
    await next.connect(data.url, data.token);
    if (mine !== attempt) {
      await next.disconnect();
      return;
    }
    useCallStore.setState({ status: "live" });
    refresh();
    if (stream !== null) {
      await Promise.all([
        whileSharing(next, lk, () => {
          refuseThirdScreen();
          return sendScreen(next, lk, stream);
        }),
        refreshDevices(),
      ]);
      return;
    }
    if (!beganWithScreen(place)) {
      try {
        await open(next, "microphone");
      } catch {
        // The person hears the others and can switch the microphone on once it is allowed.
      }
    }
    refresh();
    await refreshDevices();
  } catch (error) {
    if (mine === attempt) {
      if (!(error instanceof CallProblem)) {
        await leave();
      }
      throw error;
    }
  }
}

// Shares the screen where the person is in no call (3.29): the browser asks for it first, and only what comes after
// starts anything. `begin` starts the call, or names the one that runs; null: it has said itself what went wrong. The
// screen goes off at once when a step fails, and when the person joins another call, signs out or closes the window.
export async function bringScreen(begin: () => Promise<CallPlace | null>): Promise<void> {
  if (brought !== null) {
    return;
  }
  const mine: Brought = { stream: null };
  brought = mine;
  try {
    // Nothing that takes time comes before this (captureScreen).
    const stream = await captureScreen().catch((error: unknown) => {
      if (!choseNoScreen(error)) {
        throw new CallProblem("screen");
      }
      return null;
    });
    if (stream === null) {
      return;
    }
    mine.stream = stream;
    const place = brought === mine ? await begin() : null;
    // The person has given up meanwhile, or stopped it in the browser's own bar.
    if (place === null || brought !== mine || isOff(stream)) {
      stopCapture(stream);
      return;
    }
    brought = null;
    await joinCall(place, stream);
  } finally {
    if (brought === mine) {
      forgetBrought();
    }
  }
}

function forgetBrought(): void {
  if (brought?.stream != null) {
    stopCapture(brought.stream);
  }
  brought = null;
}

// Turns the microphone or the camera on, after the desktop app has asked the person (allowDevices).
async function open(own: Room, device: "microphone" | "camera"): Promise<void> {
  const question = Symbol(device);
  openings.add(question);
  try {
    if (!(await allowDevices())) {
      throw new CallProblem("refused");
    }
    // The person has left the call meanwhile, or closed the window: no device opens for it any more. A camera that was
    // opening already is sent to nobody and goes off within 15 seconds (docs/specification.md 3.29).
    if (room !== own) {
      return;
    }
    if (device === "microphone") {
      await own.localParticipant.setMicrophoneEnabled(true);
    } else {
      await own.localParticipant.setCameraEnabled(true);
    }
  } finally {
    openings.delete(question);
  }
}

// Leaves the call; the media server reports it to the server, the last one out ends the call.
export async function leaveCall(): Promise<void> {
  forgetBrought();
  await leave();
}

async function leave(end: CallEnd | null = null): Promise<void> {
  const current = room;
  forgetRoom();
  useCallStore.setState({ ...IDLE, end });
  await current?.disconnect();
}

// The desktop app's window was closed, and its page goes on unseen: the person leaves the call, as with a closed tab.
export function closeCall(): void {
  closings += 1;
  void leaveCall();
}

// Whether the window has stayed open since now: a call the person started before they closed it is not joined after.
export function untilClosed(): () => boolean {
  const before = closings;
  return () => closings === before;
}

export async function toggleMicrophone(): Promise<void> {
  if (room === null) {
    return;
  }
  const local = room.localParticipant;
  try {
    await (local.isMicrophoneEnabled ? local.setMicrophoneEnabled(false) : open(room, "microphone"));
  } catch (error) {
    throw error instanceof CallProblem ? error : new CallProblem("microphone");
  } finally {
    refresh();
    void refreshDevices();
  }
}

export async function toggleCamera(): Promise<void> {
  if (room === null) {
    return;
  }
  const local = room.localParticipant;
  try {
    await (local.isCameraEnabled ? local.setCameraEnabled(false) : open(room, "camera"));
  } catch (error) {
    throw error instanceof CallProblem ? error : new CallProblem("camera");
  } finally {
    refresh();
    void refreshDevices();
  }
}

// Shows the person's screen, or takes it back. At most two people show theirs: a third one waits until one of them
// stops (3.29).
export async function toggleScreen(): Promise<void> {
  if (room === null || kit === null || choosingFor === room) {
    return;
  }
  const own = room;
  const lk = kit;
  await whileSharing(own, lk, async () => {
    if (own.localParticipant.isScreenShareEnabled) {
      await endScreen(own, lk);
      return;
    }
    refuseThirdScreen();
    // Nothing that takes time comes before this (captureScreen).
    const stream = await captureScreen();
    if (room !== own) {
      stopCapture(stream);
      return;
    }
    // The one before is still on if the person chose while it was on its way out again after an outage; it may be out by
    // now.
    dropCapture();
    capture = stream;
    takeBackOff(own, lk).catch(() => {});
    // Others may have begun while the person chose.
    refuseThirdScreen();
    await sendScreen(own, lk, stream);
  });
}

// Runs what brings the person's screen into the call. If it fails, the screen is off, and the view hears why.
async function whileSharing(own: Room, lk: LiveKit, share: () => Promise<void>): Promise<void> {
  choosingFor = own;
  try {
    await share();
  } catch (error) {
    // The person left the call meanwhile: their screen is off, and there is nothing to say.
    if (room !== own) {
      return;
    }
    await endScreen(own, lk).catch(() => {});
    if (error instanceof CallProblem) {
      throw error;
    }
    if (!choseNoScreen(error)) {
      throw new CallProblem("screen");
    }
  } finally {
    if (choosingFor === own) {
      choosingFor = null;
    }
    refresh();
  }
}

function refuseThirdScreen(): void {
  const others = screensInTheWay(useCallStore.getState().people);
  if (others.length > 0) {
    throw new CallProblem(
      "screen_taken",
      others.map((person) => person.name),
    );
  }
}

async function sendScreen(own: Room, lk: LiveKit, stream: MediaStream): Promise<void> {
  const { ScreenShare, ScreenShareAudio } = lk.Track.Source;
  try {
    await sendCapture(stream, (track) =>
      own.localParticipant.publishTrack(track, {
        source: track.kind === "video" ? ScreenShare : ScreenShareAudio,
      }),
    );
  } catch (error) {
    // Otherwise the page has turned it off itself meanwhile, and said why (takesScreenBack).
    if (capture === stream) {
      throw error;
    }
  }
  // The sound may be out although the person stopped the screen before its picture was.
  await takeBackOff(own, lk).catch(() => {});
}

async function endScreen(own: Room, lk: LiveKit): Promise<void> {
  dropCapture();
  await takeBackOff(own, lk);
}

// Whether this is the picture or the sound of what the person shows, and still on.
function shows(track: Track | undefined): boolean {
  return (
    capture !== null &&
    !isOff(capture) &&
    capture.getTracks().some((one) => one === track?.mediaStreamTrack && one.readyState === "live")
  );
}

// Takes back every screen the others see of the person that is off, or that another one has replaced. LiveKit also
// sends one that went off on its way out: while the call reconnects, that takes a moment, and LiveKit listens for the
// end of a track only afterwards.
async function takeBackOff(own: Room, lk: LiveKit): Promise<void> {
  const local = own.localParticipant;
  const { ScreenShare, ScreenShareAudio } = lk.Track.Source;
  // All at once: the sound goes even if taking the picture back fails.
  await Promise.all(
    [...local.trackPublications.values()].map(async ({ source, track }) => {
      if ((source === ScreenShare || source === ScreenShareAudio) && track !== undefined && !shows(track)) {
        await local.unpublishTrack(track);
      }
    }),
  );
}

// Mutes the sound of somebody's screen for the person alone, or lets it sound again.
export function toggleScreenSound(memberId: string): void {
  if (room === null || kit === null) {
    return;
  }
  if (!mutedScreens.delete(memberId)) {
    mutedScreens.add(memberId);
  }
  hearScreen(room, kit, memberId);
  refresh();
}

// The media server sends no sound that the person has muted.
function hearScreen(own: Room, lk: LiveKit, memberId: string): void {
  const sound = own.remoteParticipants.get(memberId)?.getTrackPublication(lk.Track.Source.ScreenShareAudio);
  if (sound !== undefined && sound.isEnabled === mutedScreens.has(memberId)) {
    sound.setEnabled(!mutedScreens.has(memberId));
  }
}

export async function chooseDevice(kind: CallDevice, deviceId: string): Promise<void> {
  if (room === null) {
    return;
  }
  // An unplugged device, or one another application holds, fails. The switch stopped the one before already: the call
  // goes back to it.
  const previous = room.getActiveDevice(kind);
  const switched = await room.switchActiveDevice(kind, deviceId).catch(() => false);
  if (!switched && previous !== undefined && previous !== deviceId) {
    await room.switchActiveDevice(kind, previous).catch(() => false);
  }
  await refreshDevices();
  if (!switched) {
    throw new CallProblem("device");
  }
}

// The click that lets the browser play the others' voices.
export async function allowAudio(): Promise<void> {
  await room?.startAudio();
  refresh();
}

export function wantCall(callId: string): void {
  useCallStore.setState({ wanted: callId });
}

// Whether the person wanted to join this call; asking takes the wish.
export function takeWantedCall(callId: string): boolean {
  if (useCallStore.getState().wanted !== callId) {
    return false;
  }
  useCallStore.setState({ wanted: null });
  return true;
}

// The view has said why the person's screen is off.
export function forgetScreenGone(): void {
  useCallStore.setState({ screenGone: null });
}

// The view has said why the person is out of the call.
export function forgetEnd(): void {
  useCallStore.setState({ end: null });
}
