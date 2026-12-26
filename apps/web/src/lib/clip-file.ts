import { measureMp4 } from "./clip-mp4.ts";
import { indexWebm } from "./clip-webm.ts";

// What a file is put together from: bytes of its own, or a piece of the recording.
export type FilePart = Uint8Array<ArrayBuffer> | { from: number; to: number };

// A recording that says how long it is.
export interface MeasuredFile {
  parts: FilePart[];
  durationMs: number;
}

// The recording as every supported browser plays it and jumps in it, with its duration in milliseconds. A browser writes
// it while it records, before it knows how long it gets; what it leaves out is added here, without touching sound and
// picture. A recording this module cannot read stays as it is, without a duration.
export async function finishedClip(recording: Blob): Promise<{ content: Blob; durationMs: number | null }> {
  const bytes = new Uint8Array(await recording.arrayBuffer());
  const measured = indexWebm(bytes) ?? measureMp4(bytes);
  if (measured === null || measured.durationMs < 1) {
    return { content: recording, durationMs: null };
  }
  const parts = measured.parts.map((part) => (part instanceof Uint8Array ? part : recording.slice(part.from, part.to)));
  return { content: new Blob(parts, { type: recording.type }), durationMs: measured.durationMs };
}
