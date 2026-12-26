import { CLIP_MAX_MS, CLIP_WARNINGS_MS } from "../constants/clips.ts";
import type { AttachmentConversation, AttachmentPlace } from "./attachments.ts";

export type ClipKind = "audio" | "video";

export interface ClipFormat {
  // The type of the file.
  type: string;
  // What the recorder is asked for: the type with its codecs.
  mimeType: string;
  extension: string;
}

// The formats of a clip, the first that the browser records wins. Only what Chromium, Firefox and WebKit all play is
// here (specification 3.7): VP9 and AV1 depend on the device, Ogg does not play in Safari. AAC comes before Opus, because
// other programs play it as well; Chromium has it only on some systems.
const FORMATS: Record<ClipKind, readonly ClipFormat[]> = {
  audio: [
    { type: "audio/mp4", mimeType: "audio/mp4;codecs=mp4a.40.2", extension: "m4a" },
    { type: "audio/mp4", mimeType: "audio/mp4;codecs=opus", extension: "m4a" },
    { type: "audio/webm", mimeType: "audio/webm;codecs=opus", extension: "webm" },
  ],
  video: [
    { type: "video/mp4", mimeType: "video/mp4;codecs=avc1.42E01F,mp4a.40.2", extension: "mp4" },
    { type: "video/mp4", mimeType: "video/mp4;codecs=avc1.42E01F,opus", extension: "mp4" },
    { type: "video/webm", mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
  ],
};

// The format a clip is recorded in; null if the browser records none of them.
export function clipFormat(kind: ClipKind, records: (mimeType: string) => boolean): ClipFormat | null {
  return FORMATS[kind].find((format) => records(format.mimeType)) ?? null;
}

// The name of a clip says what it is and when it was recorded, in the person's own time; everybody sees it, so it is in
// nobody's language.
export function clipName(kind: ClipKind, extension: string, at: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())].join("-");
  const time = [two(at.getHours()), two(at.getMinutes()), two(at.getSeconds())].join("-");
  return `${kind}-${day}-${time}.${extension}`;
}

// Why nothing was recorded. "denied": the person or the system refused access; "missing": there is no such device;
// "busy": another program holds it.
export type ClipFailure = "denied" | "missing" | "busy" | "empty" | "unknown";

const FAILURES = new Map<string, ClipFailure>([
  ["NotAllowedError", "denied"],
  ["SecurityError", "denied"],
  ["NotFoundError", "missing"],
  ["OverconstrainedError", "missing"],
  ["NotReadableError", "busy"],
  ["AbortError", "busy"],
]);

export function clipFailure(error: unknown): ClipFailure {
  return (error instanceof Error ? FAILURES.get(error.name) : undefined) ?? "unknown";
}

// Why a recording ended. "stopped": the person ended it. By itself it ends when the longest time or the largest size is
// reached, the page is hidden, its composer is left, a call begins, or the device goes away.
export type ClipEnd = "stopped" | "limit" | "size" | "hidden" | "left" | "call" | "device";

export function clipTimeLeft(elapsedMs: number): number {
  return Math.max(CLIP_MAX_MS - elapsedMs, 0);
}

// The warning that a screen reader hears at this point: the smallest one that has been reached, null before the first.
export function clipWarning(leftMs: number): number | null {
  return CLIP_WARNINGS_MS.findLast((warning) => leftMs <= warning) ?? null;
}

// The conversations with a clip on a composer of theirs, each once.
export function conversationsWithClips(
  places: Readonly<Record<string, { place: AttachmentPlace }>>,
): AttachmentConversation[] {
  const found = new Map<string, AttachmentConversation>();
  for (const { place } of Object.values(places)) {
    found.set(place.conversationId, { spaceId: place.spaceId, conversationId: place.conversationId });
  }
  return [...found.values()];
}
