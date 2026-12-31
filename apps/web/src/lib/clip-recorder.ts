import { create } from "zustand";
import {
  CLIP_AUDIO_BITS_PER_SECOND,
  CLIP_KEYFRAME_MS,
  CLIP_MAX_BYTES,
  CLIP_MAX_MS,
  CLIP_SLICE_MS,
  CLIP_VIDEO_BITS_PER_SECOND,
  CLIP_VIDEO_FRAMES_PER_SECOND,
  CLIP_VIDEO_HEIGHT,
  CLIP_VIDEO_WIDTH,
} from "@/constants/clips";
import type { AttachmentPlace } from "@/lib/attachments";
import { useCallStore } from "@/lib/call-session";
import { finishedClip } from "@/lib/clip-file";
import {
  type ClipEnd,
  type ClipFailure,
  type ClipFormat,
  type ClipKind,
  clipFailure,
  clipFormat,
  clipName,
} from "@/lib/clips";
import { allowDevices, offersDevices } from "@/lib/desktop";
import { type MediaHint, mediaHint } from "@/lib/media";
import { readMediaHint } from "@/lib/media-hint";
import { pausePlayback } from "@/lib/playback";

// A clip that was recorded and is not attached yet.
export interface RecordedClip {
  file: File;
  // Plays the clip in this tab; valid until the clip is discarded or attached.
  url: string;
  media: MediaHint | null;
  ended: ClipEnd;
}

export type ClipState =
  // The browser or the desktop app asks for access.
  | { phase: "asking"; kind: ClipKind }
  // `startedAt` counts like performance.now().
  | { phase: "recording"; kind: ClipKind; stream: MediaStream; startedAt: number }
  | { phase: "finishing"; kind: ClipKind }
  | { phase: "review"; kind: ClipKind; clip: RecordedClip }
  | { phase: "failed"; kind: ClipKind; failure: ClipFailure };

interface PlacedClip extends AttachmentPlace {
  state: ClipState;
}

interface ClipStore {
  // Per composer (`AttachmentPlace.key`), what is being recorded or was recorded there. Like the files of a composer, it
  // lives in the tab's memory and outlasts the look at another conversation.
  places: Record<string, PlacedClip>;
  // The composer that holds the microphone now; there is one recording at a time.
  active: string | null;
}

export const useClipStore = create<ClipStore>(() => ({ places: {}, active: null }));

// The recording that runs. `recorder` is null while the person is asked for access.
interface Session {
  key: string;
  kind: ClipKind;
  recorder: MediaRecorder | null;
  stream: MediaStream | null;
  ended: ClipEnd;
  // The clip is not wanted any more.
  dropped: boolean;
  // Stops listening for a call.
  leaveCalls: () => void;
}

let session: Session | null = null;

function setClip(place: AttachmentPlace, state: ClipState): void {
  useClipStore.setState(({ places }) => ({ places: { ...places, [place.key]: { ...place, state } } }));
}

function clearClip(key: string): void {
  const { places } = useClipStore.getState();
  const former = places[key]?.state;
  if (former === undefined) {
    return;
  }
  if (former.phase === "review") {
    URL.revokeObjectURL(former.clip.url);
  }
  const { [key]: _gone, ...rest } = places;
  useClipStore.setState({ places: rest });
}

// The kinds of clip this page offers. In the desktop app only those whose devices it lets its window use, which it does
// not on every system (specification 9), and none in a browser that records no format every other one plays.
export const clipKinds: readonly ClipKind[] = (["audio", "video"] as const).filter(
  (kind) =>
    (kind === "audio" ? offersDevices("microphone") : offersDevices("microphone", "camera")) &&
    typeof MediaRecorder === "function" &&
    navigator.mediaDevices !== undefined &&
    clipFormat(kind, (mimeType) => MediaRecorder.isTypeSupported(mimeType)) !== null,
);

function open(kind: ClipKind): Promise<MediaStream> {
  if (kind === "audio") {
    return navigator.mediaDevices.getUserMedia({ audio: true });
  }
  return navigator.mediaDevices.getUserMedia({
    audio: true,
    video: {
      facingMode: "user",
      width: { ideal: CLIP_VIDEO_WIDTH, max: CLIP_VIDEO_WIDTH },
      height: { ideal: CLIP_VIDEO_HEIGHT, max: CLIP_VIDEO_HEIGHT },
      frameRate: { ideal: CLIP_VIDEO_FRAMES_PER_SECOND, max: CLIP_VIDEO_FRAMES_PER_SECOND },
    },
  });
}

function release(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function endSession(own: Session): void {
  own.leaveCalls();
  if (session === own) {
    session = null;
    useClipStore.setState({ active: null });
  }
}

// Asks for the devices and records until somebody ends it or the longest time is reached.
export async function startClip(place: AttachmentPlace, kind: ClipKind): Promise<void> {
  if (session !== null || useCallStore.getState().status !== "idle") {
    return;
  }
  const format = clipFormat(kind, (mimeType) => MediaRecorder.isTypeSupported(mimeType));
  if (format === null) {
    return;
  }
  const own: Session = {
    key: place.key,
    kind,
    recorder: null,
    stream: null,
    ended: "stopped",
    dropped: false,
    // From the question on, not only once access is given: a call may begin and end in between.
    leaveCalls: useCallStore.subscribe((state) => {
      if (state.status === "idle") {
        return;
      }
      if (own.recorder === null) {
        discardClip(own.key);
      } else {
        endClip("call");
      }
    }),
  };
  session = own;
  // What the loudspeaker plays would be on the recording.
  pausePlayback();
  clearClip(place.key);
  setClip(place, { phase: "asking", kind });
  useClipStore.setState({ active: place.key });
  try {
    if (!(await allowDevices())) {
      if (!own.dropped) {
        endSession(own);
        setClip(place, { phase: "failed", kind, failure: "refused" });
      }
      return;
    }
    // Given up while the app asked: no device opens for it any more.
    if (own.dropped) {
      return;
    }
    const stream = await open(kind);
    own.stream = stream;
    // The person may have taken their time to answer: no camera runs behind another tab.
    if (own.dropped || (kind === "video" && document.hidden)) {
      release(stream);
      if (!own.dropped) {
        discardClip(place.key);
      }
      return;
    }
    record(place, own, stream, format);
  } catch (error) {
    if (own.stream !== null) {
      release(own.stream);
    }
    if (!own.dropped) {
      endSession(own);
      setClip(place, { phase: "failed", kind, failure: clipFailure(error) });
    }
  }
}

function record(place: AttachmentPlace, own: Session, stream: MediaStream, format: ClipFormat): void {
  const { kind } = own;
  const recorder = new MediaRecorder(stream, {
    mimeType: format.mimeType,
    audioBitsPerSecond: CLIP_AUDIO_BITS_PER_SECOND,
    ...(kind === "video" && { videoBitsPerSecond: CLIP_VIDEO_BITS_PER_SECOND }),
    // Not in the types yet: how often a whole picture comes. A browser that does not know it decides itself.
    ...(kind === "video" && { videoKeyFrameIntervalDuration: CLIP_KEYFRAME_MS }),
  });
  const pieces: Blob[] = [];
  let size = 0;
  const recordedAt = new Date();
  const onHidden = () => {
    // Nobody sees any more that the camera is on.
    if (document.hidden) {
      endClip("hidden");
    }
  };
  recorder.ondataavailable = (event) => {
    pieces.push(event.data);
    size += event.data.size;
    if (size >= CLIP_MAX_BYTES) {
      endClip("size");
    }
  };
  recorder.onstop = () => {
    window.clearTimeout(limit);
    document.removeEventListener("visibilitychange", onHidden);
    // It also stops by itself, once the device is gone or the person has withdrawn the access.
    release(stream);
    endSession(own);
    if (!own.dropped) {
      const name = clipName(kind, format.extension, recordedAt);
      void finish(place, own, new Blob(pieces, { type: format.type }), name);
    }
  };
  // The recorder goes on as long as one track lasts: without this, a video would lose its sound without a word.
  for (const track of stream.getTracks()) {
    track.addEventListener("ended", () => endClip("device"));
  }
  own.recorder = recorder;
  recorder.start(CLIP_SLICE_MS);
  const limit = window.setTimeout(() => endClip("limit"), CLIP_MAX_MS);
  // Unless somebody ends the recording from here on, the device did.
  own.ended = "device";
  if (kind === "video") {
    document.addEventListener("visibilitychange", onHidden);
  }
  setClip(place, { phase: "recording", kind, stream, startedAt: performance.now() });
}

async function finish(place: AttachmentPlace, own: Session, recording: Blob, name: string): Promise<void> {
  const { kind, ended } = own;
  if (recording.size === 0) {
    setClip(place, { phase: "failed", kind, failure: "empty" });
    return;
  }
  const finishing: ClipState = { phase: "finishing", kind };
  setClip(place, finishing);
  // If it cannot be finished, for example without memory for it, it is still what the person recorded.
  const { content, durationMs } = await finishedClip(recording).catch(() => ({ content: recording, durationMs: null }));
  const read = await readMediaHint(content);
  // Discarded in the meantime, or the next one has begun.
  if (useClipStore.getState().places[place.key]?.state !== finishing) {
    return;
  }
  const file = new File([content], name, { type: recording.type });
  const media = mediaHint((durationMs ?? read?.durationMs ?? 0) / 1000, read?.width ?? 0, read?.height ?? 0);
  setClip(place, { phase: "review", kind, clip: { file, url: URL.createObjectURL(file), media, ended } });
}

// Ends the recording that runs and lets go of the devices at once; the clip then waits to be listened to.
export function endClip(ended: ClipEnd): void {
  const own = session;
  if (own === null || own.recorder === null || own.recorder.state === "inactive") {
    return;
  }
  own.ended = ended;
  own.recorder.stop();
  if (own.stream !== null) {
    release(own.stream);
  }
}

// Takes away what is on this composer, whatever has become of it: a question for access, a recording, a clip, an error.
export function discardClip(key: string): void {
  if (session !== null && session.key === key) {
    const own = session;
    own.dropped = true;
    if (own.recorder !== null && own.recorder.state !== "inactive") {
      own.recorder.stop();
    }
    if (own.stream !== null) {
      release(own.stream);
    }
    endSession(own);
  }
  clearClip(key);
}

// The composer is gone from the page or covered: nothing is recorded that nobody sees. A clip stays until the person comes back.
export function leaveClip(key: string): void {
  const state = useClipStore.getState().places[key]?.state;
  if (state?.phase === "recording") {
    endClip("left");
  } else if (state?.phase === "asking" || state?.phase === "failed") {
    discardClip(key);
  }
}

// The desktop app's window was closed, and its page goes on unseen: a recording ends and waits at its composer, a
// question for access is given up.
export function closeClip(): void {
  if (session?.recorder === null) {
    discardClip(session.key);
  } else {
    endClip("hidden");
  }
}

// Whether a clip is recorded or waits on this composer.
export function hasPendingClip(key: string): boolean {
  const state = useClipStore.getState().places[key]?.state;
  return state !== undefined && state.phase !== "failed";
}

// The same for all composers: reloading the page would discard it.
export function hasPendingClips(): boolean {
  return Object.keys(useClipStore.getState().places).some(hasPendingClip);
}

// The composers on which a clip is recorded or waits.
export function clipPlaces(): AttachmentPlace[] {
  return Object.values(useClipStore.getState().places);
}

// Discards the clips at these composers (`AttachmentPlace.key`): the composers no longer exist.
export function discardClips(keys: ReadonlySet<string>): void {
  for (const key of keys) {
    discardClip(key);
  }
}

// The session has ended: nothing is recorded any more, and whoever signs in next in this tab hears nothing that waits.
export function forgetClips(): void {
  for (const key of Object.keys(useClipStore.getState().places)) {
    discardClip(key);
  }
}
