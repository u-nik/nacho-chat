import type { Participant, Room, Track } from "livekit-client";
import { create } from "zustand";
import { api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { allowDevices } from "@/lib/desktop";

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
  screen: Track | null;
}

export type CallStatus = "idle" | "joining" | "live" | "reconnecting";

// Why the person is no longer in the call, if they did not leave themselves.
export type CallEnd = "removed" | "ended" | "lost";

interface CallState {
  status: CallStatus;
  place: CallPlace | null;
  people: CallPerson[];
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
  // For `screen_taken`: who shows their screen.
  readonly by: string;

  constructor(reason: CallProblemReason, by = "") {
    super(reason);
    this.name = "CallProblem";
    this.reason = reason;
    this.by = by;
  }
}

let kit: LiveKit | null = null;
let room: Room | null = null;
// Counts the attempts: an answer that arrives after the person left or joined another call is dropped.
let attempt = 0;
// Counts how often the desktop app's window was closed (closeCall).
let closings = 0;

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
  const microphone = participant.getTrackPublication(lk.Track.Source.Microphone);
  return {
    id: participant.identity,
    name: participant.name === undefined || participant.name === "" ? participant.identity : participant.name,
    local,
    speaking: participant.isSpeaking,
    microphone: microphone !== undefined && !microphone.isMuted && microphone.track !== undefined,
    camera: camera?.track !== undefined && !camera.isMuted ? camera.track : null,
    screen: screen?.track !== undefined && !screen.isMuted ? screen.track : null,
  };
}

// What the room shows now: whoever is in it and what the person sends.
function refresh(): void {
  if (room === null || kit === null) {
    return;
  }
  const lk = kit;
  const local = room.localParticipant;
  useCallStore.setState({
    people: [personOf(lk, local, true), ...[...room.remoteParticipants.values()].map((p) => personOf(lk, p, false))],
    microphone: local.isMicrophoneEnabled,
    camera: local.isCameraEnabled,
    screen: local.isScreenShareEnabled,
    audioBlocked: !room.canPlaybackAudio,
  });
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
  ] as const) {
    next.on(event, () => {
      if (room === next) {
        refresh();
      }
    });
  }
  next.on(RoomEvent.TrackSubscribed, (track) => {
    play(track);
    if (room === next) {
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
      refresh();
    }
  });
  next.on(RoomEvent.Disconnected, (reason) => {
    if (room !== next) {
      return;
    }
    room = null;
    attempt += 1;
    silenceAll();
    useCallStore.setState({ ...IDLE, end: endOf(lk, reason) });
  });
}

function silenceAll(): void {
  for (const element of document.querySelectorAll("[data-call-audio]")) {
    element.remove();
  }
}

// Joins a call: the server checks whether the person may and hands out a short-lived token (3.29), the media server
// takes it. The microphone is on from the start; without permission for it the person listens. Leaves the call
// the person is in first. Throws what went wrong; the call is then left again.
export async function joinCall(place: CallPlace): Promise<void> {
  const state = useCallStore.getState();
  if (state.place?.callId === place.callId && state.status !== "idle") {
    return;
  }
  const left = leaveCall();
  const mine = attempt;
  await left;
  // The person left again, joined another call or closed the window in the meantime.
  if (mine !== attempt) {
    return;
  }
  useCallStore.setState({ ...IDLE, status: "joining", place, end: null });
  try {
    const [{ data }, lk] = await Promise.all([
      api.POST(TOKENS_PATH, {
        params: { path: { spaceId: place.spaceId, conversationId: place.conversationId, callId: place.callId } },
      }),
      loadKit(),
    ]);
    if (mine !== attempt || data === undefined) {
      return;
    }
    const next = new lk.Room({ adaptiveStream: true, dynacast: true });
    wire(lk, next);
    room = next;
    await next.connect(data.url, data.token);
    if (mine !== attempt) {
      await next.disconnect();
      return;
    }
    useCallStore.setState({ status: "live" });
    refresh();
    try {
      await open(next, "microphone");
    } catch {
      // The person hears the others and can switch the microphone on once it is allowed.
    }
    refresh();
    await refreshDevices();
  } catch (error) {
    if (mine === attempt) {
      await leaveCall();
      throw error;
    }
  }
}

// Turns the microphone or the camera on, after the desktop app has asked the person (allowDevices).
async function open(own: Room, device: "microphone" | "camera"): Promise<void> {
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
}

// Leaves the call; the media server reports it to the server, the last one out ends the call.
export async function leaveCall(): Promise<void> {
  attempt += 1;
  const current = room;
  room = null;
  silenceAll();
  useCallStore.setState({ ...IDLE, end: null });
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

// One screen at a time: while somebody else shows theirs, the person waits for them to stop.
export async function toggleScreen(): Promise<void> {
  if (room === null) {
    return;
  }
  const local = room.localParticipant;
  if (!local.isScreenShareEnabled) {
    const sharer = useCallStore.getState().people.find((person) => !person.local && person.screen !== null);
    if (sharer !== undefined) {
      throw new CallProblem("screen_taken", sharer.name);
    }
  }
  try {
    await local.setScreenShareEnabled(!local.isScreenShareEnabled, { audio: true });
  } catch (error) {
    // Whoever cancels the browser's choice of screen has changed their mind: that is no problem.
    if (!(error instanceof Error && error.name === "NotAllowedError")) {
      throw new CallProblem("screen");
    }
  } finally {
    refresh();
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

// The view has said why the person is out of the call.
export function forgetEnd(): void {
  useCallStore.setState({ end: null });
}
