import type { MeasuredFile } from "./clip-file.ts";

// What a browser records as MP4 comes in pieces (fragments), because its length was not known when it began. Chromium
// then states a wrong length for each track, which Firefox believes: it stops jumping after a fraction of a second.
// This module takes the wrong lengths out and states the right one where a file in pieces has it (`mehd`), see
// docs/specification.md 3.11. Sound and picture stay as they were recorded.

interface Box {
  type: string;
  // Where the box begins, where its content begins, and where it ends.
  start: number;
  content: number;
  end: number;
}

interface Track {
  // Units of the track per second.
  scale: number;
  // How long a sample is unless a fragment says otherwise.
  sample: number;
  // Where the last sample ends, in units of the track.
  end: number;
}

const MEHD_LENGTH = 16;
// Flags of `tfhd` and `trun`: which fields are there.
const BASE_DATA_OFFSET = 0x1;
const DESCRIPTION_INDEX = 0x2;
const DEFAULT_DURATION = 0x8;
const BASE_IS_MOOF = 0x20000;
const DATA_OFFSET = 0x1;
const FIRST_SAMPLE_FLAGS = 0x4;
const SAMPLE_DURATION = 0x100;
const SAMPLE_FIELDS = [SAMPLE_DURATION, 0x200, 0x400, 0x800];

class Unreadable extends Error {}

function* boxes(view: DataView, from: number, to: number): Generator<Box> {
  for (let at = from; at + 8 <= to; ) {
    let size = view.getUint32(at);
    let content = at + 8;
    if (size === 1 && at + 16 <= to) {
      size = Number(view.getBigUint64(at + 8));
      content = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < content - at || at + size > to) {
      // The piece the recording ended in.
      return;
    }
    const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(at + i)));
    yield { type, start: at, content, end: at + size };
    at += size;
  }
}

function find(view: DataView, parent: Box, ...path: string[]): Box | undefined {
  let box: Box | undefined = parent;
  for (const type of path) {
    box = box && [...boxes(view, box.content, box.end)].find((child) => child.type === type);
  }
  return box;
}

// Where `mvhd`, `tkhd` and `mdhd` state a length, and the units per second, which `tkhd` does not state.
function lengthField(view: DataView, box: Box): { at: number; wide: boolean; scaleAt: number } {
  const wide = view.getUint8(box.content) === 1;
  const times = box.content + 4 + (wide ? 16 : 8);
  return { at: box.type === "tkhd" ? times + 8 : times + 4, wide, scaleAt: times };
}

// How long the samples of a run last together.
function runLength(view: DataView, run: Box, sample: number): number {
  const flags = view.getUint32(run.content) & 0xffffff;
  const count = view.getUint32(run.content + 4);
  if (!(flags & SAMPLE_DURATION)) {
    return count * sample;
  }
  const first = run.content + 8 + (flags & DATA_OFFSET ? 4 : 0) + (flags & FIRST_SAMPLE_FLAGS ? 4 : 0);
  const step = 4 * SAMPLE_FIELDS.filter((field) => flags & field).length;
  if (first + count * step > run.end) {
    throw new Unreadable();
  }
  let length = 0;
  for (let i = 0; i < count; i += 1) {
    length += view.getUint32(first + i * step);
  }
  return length;
}

function readFragment(view: DataView, moof: Box, tracks: Map<number, Track>): void {
  for (const traf of boxes(view, moof.content, moof.end)) {
    if (traf.type !== "traf") {
      continue;
    }
    const header = find(view, traf, "tfhd");
    const track = header && tracks.get(view.getUint32(header.content + 4));
    if (!header || !track) {
      throw new Unreadable();
    }
    const flags = view.getUint32(header.content) & 0xffffff;
    if (flags & BASE_DATA_OFFSET || !(flags & BASE_IS_MOOF)) {
      // The samples are found by their place in the file, which the new box would move.
      throw new Unreadable();
    }
    const sample =
      flags & DEFAULT_DURATION
        ? view.getUint32(header.content + 8 + (flags & DESCRIPTION_INDEX ? 4 : 0))
        : track.sample;
    let end = track.end;
    for (const part of boxes(view, traf.content, traf.end)) {
      if (part.type === "tfdt") {
        end =
          view.getUint8(part.content) === 1
            ? Number(view.getBigUint64(part.content + 4))
            : view.getUint32(part.content + 4);
      } else if (part.type === "trun") {
        end += runLength(view, part, sample);
      }
    }
    track.end = Math.max(track.end, end);
  }
}

// The recording with its length; null if it is no MP4 in pieces.
export function measureMp4(bytes: Uint8Array): MeasuredFile | null {
  try {
    return readParts(bytes);
  } catch (error) {
    if (error instanceof Unreadable || error instanceof RangeError) {
      return null;
    }
    throw error;
  }
}

function readParts(bytes: Uint8Array): MeasuredFile | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = [...boxes(view, 0, bytes.length)];
  const moov = top.find((box) => box.type === "moov");
  const mvhd = moov && find(view, moov, "mvhd");
  const mvex = moov && find(view, moov, "mvex");
  if (top[0]?.type !== "ftyp" || !moov || !mvhd || !mvex) {
    return null;
  }

  const tracks = new Map<number, Track>();
  const lengths = [lengthField(view, mvhd)];
  const movieScale = view.getUint32(lengths[0]?.scaleAt ?? 0);
  for (const trak of boxes(view, moov.content, moov.end)) {
    if (trak.type !== "trak") {
      continue;
    }
    const tkhd = find(view, trak, "tkhd");
    const mdhd = find(view, trak, "mdia", "mdhd");
    if (!tkhd || !mdhd) {
      return null;
    }
    const track = lengthField(view, tkhd);
    const media = lengthField(view, mdhd);
    lengths.push(track, media);
    // The number of the track stands before its length, with four bytes between them.
    tracks.set(view.getUint32(track.at - 8), { scale: view.getUint32(media.scaleAt), sample: 0, end: 0 });
  }
  for (const trex of boxes(view, mvex.content, mvex.end)) {
    const track = trex.type === "trex" ? tracks.get(view.getUint32(trex.content + 4)) : undefined;
    if (track) {
      track.sample = view.getUint32(trex.content + 12);
    }
  }
  for (const box of top) {
    if (box.type === "moof") {
      readFragment(view, box, tracks);
    }
  }
  const seconds = Math.max(0, ...[...tracks.values()].map((track) => (track.scale ? track.end / track.scale : 0)));
  if (seconds === 0 || movieScale === 0) {
    return null;
  }

  // Everything up to the end of `moov` is written anew; the rest stays, without the index at the end (`mfra`), whose
  // places in the file would be off, and without a piece that was cut off.
  const stated = find(view, mvex, "mehd");
  const skipped = stated ? stated.end - stated.start : 0;
  const grown = MEHD_LENGTH - skipped;
  const start = new Uint8Array(moov.end - moov.start + grown);
  const own = new DataView(start.buffer);
  const mehd = mvex.content - moov.start;
  start.set(bytes.subarray(moov.start, mvex.content));
  own.setUint32(mehd, MEHD_LENGTH);
  start.set(
    [..."mehd"].map((letter) => letter.charCodeAt(0)),
    mehd + 4,
  );
  own.setUint32(mehd + 12, Math.round(seconds * movieScale));
  let at = mehd + MEHD_LENGTH;
  for (const box of boxes(view, mvex.content, mvex.end)) {
    if (box.start !== stated?.start) {
      start.set(bytes.subarray(box.start, box.end), at);
      at += box.end - box.start;
    }
  }
  start.set(bytes.subarray(mvex.end, moov.end), at);
  own.setUint32(0, start.length);
  own.setUint32(mvex.start - moov.start, mvex.end - mvex.start + grown);
  for (const { at: field, wide } of lengths) {
    if (wide) {
      own.setBigUint64(field - moov.start, 0n);
    } else {
      own.setUint32(field - moov.start, 0);
    }
  }
  const fragments = top.filter((box) => box.start >= moov.end && box.type !== "mfra");
  return {
    parts: [{ from: 0, to: moov.start }, start, ...fragments.map((box) => ({ from: box.start, to: box.end }))],
    durationMs: Math.round(seconds * 1000),
  };
}
