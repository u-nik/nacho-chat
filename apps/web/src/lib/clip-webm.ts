import type { MeasuredFile } from "./clip-file.ts";

// What a browser records as WebM has no duration and no index: it was written while it was recorded. Chromium then
// cannot jump in it, and gives up on a sound recorded by Firefox at the first jump (docs/specification.md 3.11). This
// module writes both: it reads where the parts of the file lie and puts them together anew. Sound and picture stay as
// they were recorded.

// Elements of a WebM file (Matroska), by their ID as it stands in the file.
const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMESTAMP_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_NUMBER = 0xd7;
const TRACK_TYPE = 0x83;
const CLUSTER = 0x1f43b675;
const CLUSTER_TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const REFERENCE_BLOCK = 0xfb;
const CUES = 0x1c53bb6b;
const CUE_POINT = 0xbb;
const CUE_TIME = 0xb3;
const CUE_TRACK_POSITIONS = 0xb7;
const CUE_TRACK = 0xf7;
const CUE_CLUSTER_POSITION = 0xf1;

// What may follow a cluster whose length the file does not say: the other parts of the segment.
const SEGMENT_PARTS = new Set([CLUSTER, CUES, INFO, TRACKS, 0x114d9b74, 0x1043a770, 0x1254c367, 0x1941a469]);

const VIDEO_TRACK = 1;
const KEYFRAME = 0x80;
// In nanoseconds, unless the file says otherwise.
const DEFAULT_SCALE = 1_000_000;
// A jump lands at most this far before the place asked for, in milliseconds, as far as the recording allows it.
const CUE_EVERY_MS = 1000;

interface Element {
  id: number;
  // Where the element begins, where its content begins, and where it ends.
  start: number;
  content: number;
  end: number;
  // The file does not say how long it is.
  open: boolean;
}

interface Cue {
  time: number;
  track: number;
  cluster: number;
}

class Unreadable extends Error {}

// The number of bytes of a number of variable length, from its first byte.
function lengthOf(first: number): number {
  const length = Math.clz32(first) - 23;
  if (length > 8) {
    throw new Unreadable();
  }
  return length;
}

function readElement(bytes: Uint8Array, at: number, end: number): Element {
  const idLength = lengthOf(bytes[at] ?? 0);
  const sizeAt = at + idLength;
  const sizeLength = lengthOf(bytes[sizeAt] ?? 0);
  const content = sizeAt + sizeLength;
  if (idLength > 4 || content > end) {
    throw new Unreadable();
  }
  let id = 0;
  for (let i = at; i < sizeAt; i += 1) {
    id = id * 256 + (bytes[i] ?? 0);
  }
  let size = (bytes[sizeAt] ?? 0) & (0xff >> sizeLength);
  let open = size === 0xff >> sizeLength;
  for (let i = sizeAt + 1; i < content; i += 1) {
    open &&= bytes[i] === 0xff;
    size = size * 256 + (bytes[i] ?? 0);
  }
  // A recording that was cut off ends in the middle of an element.
  return { id, start: at, content, end: open ? end : Math.min(content + size, end), open };
}

function* children(bytes: Uint8Array, parent: Element): Generator<Element> {
  for (let at = parent.content; at < parent.end; ) {
    const child = readElement(bytes, at, parent.end);
    yield child;
    at = child.end;
  }
}

function readUint(bytes: Uint8Array, element: Element): number {
  let value = 0;
  for (let i = element.content; i < element.end; i += 1) {
    value = value * 256 + (bytes[i] ?? 0);
  }
  return value;
}

function idBytes(id: number): number[] {
  const bytes: number[] = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return bytes;
}

// A whole number in eight bytes, so that where something lies does not change how long the index is.
function uint(value: number): number[] {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return [...bytes];
}

function head(id: number, size: number): number[] {
  const length = uint(size);
  length[0] = 0x01;
  return [...idBytes(id), ...length];
}

function element(id: number, content: number[]): number[] {
  return [...head(id, content.length), ...content];
}

// The number of the track with the picture, 0 without one.
function videoTrack(bytes: Uint8Array, tracks: Element): number {
  for (const entry of children(bytes, tracks)) {
    if (entry.id !== TRACK_ENTRY) {
      continue;
    }
    let number = 0;
    let type = 0;
    for (const field of children(bytes, entry)) {
      if (field.id === TRACK_NUMBER) {
        number = readUint(bytes, field);
      } else if (field.id === TRACK_TYPE) {
        type = readUint(bytes, field);
      }
    }
    if (type === VIDEO_TRACK) {
      return number;
    }
  }
  return 0;
}

// A block of sound or picture: its track, its time after that of its cluster, and whether decoding can begin there.
function readBlock(bytes: Uint8Array, block: Element): { track: number; time: number; keyframe: boolean } {
  const trackLength = lengthOf(bytes[block.content] ?? 0);
  // More than 127 tracks no recording has.
  const track = trackLength === 1 ? (bytes[block.content] ?? 0) & 0x7f : 0;
  const timeAt = block.content + trackLength;
  if (timeAt + 3 > block.end) {
    throw new Unreadable();
  }
  const time = (((bytes[timeAt] ?? 0) << 24) >> 16) | (bytes[timeAt + 1] ?? 0);
  return { track, time, keyframe: ((bytes[timeAt + 2] ?? 0) & KEYFRAME) !== 0 };
}

// The end of a cluster and what is in it: its time and that of its last block, its tracks, and where a jump may land.
function readCluster(bytes: Uint8Array, cluster: Element, video: number) {
  let time = 0;
  let last = 0;
  let end = cluster.end;
  const entries: Omit<Cue, "cluster">[] = [];
  const tracks = new Set<number>();
  for (const child of children(bytes, cluster)) {
    if (cluster.open && SEGMENT_PARTS.has(child.id)) {
      end = child.start;
      break;
    }
    if (child.id === CLUSTER_TIMESTAMP) {
      time = readUint(bytes, child);
      continue;
    }
    let block: ReturnType<typeof readBlock> | undefined;
    if (child.id === SIMPLE_BLOCK) {
      block = readBlock(bytes, child);
    } else if (child.id === BLOCK_GROUP) {
      const parts = [...children(bytes, child)];
      const inner = parts.find((part) => part.id === BLOCK);
      if (inner) {
        block = { ...readBlock(bytes, inner), keyframe: !parts.some((part) => part.id === REFERENCE_BLOCK) };
      }
    }
    if (!block) {
      continue;
    }
    last = Math.max(last, time + block.time);
    tracks.add(block.track);
    // With a picture, only its keyframes; of sound alone, the beginning of every cluster.
    if (video ? block.track === video && block.keyframe : entries.length === 0) {
      entries.push({ time: time + block.time, track: block.track });
    }
  }
  return { end, time, last, entries, tracks };
}

// The recording with its duration and an index; null if it is no WebM.
export function indexWebm(bytes: Uint8Array): MeasuredFile | null {
  try {
    return readParts(bytes);
  } catch (error) {
    if (error instanceof Unreadable) {
      return null;
    }
    throw error;
  }
}

function readParts(bytes: Uint8Array): MeasuredFile | null {
  const header = readElement(bytes, 0, bytes.length);
  if (header.id !== EBML || header.open) {
    return null;
  }
  const segment = readElement(bytes, header.end, bytes.length);
  if (segment.id !== SEGMENT) {
    return null;
  }
  let info: Element | undefined;
  let tracks: Element | undefined;
  let video = 0;
  let last = 0;
  const clusters: { from: number; to: number }[] = [];
  const cues: Cue[] = [];
  for (let at = segment.content; at < segment.end; ) {
    const part = readElement(bytes, at, segment.end);
    at = part.end;
    if (part.id === INFO) {
      info = part;
    } else if (part.id === TRACKS) {
      tracks = part;
      video = videoTrack(bytes, part);
    } else if (part.id === CLUSTER) {
      const read = readCluster(bytes, part, video);
      at = read.end;
      last = Math.max(last, read.last);
      if (clusters.length === 0) {
        // Every track begins in the index with the file: Chromium starts at the track that begins first, and what lies
        // before the time in the index it leaves out, the first keyframe too.
        cues.push(...[...read.tracks].map((track) => ({ time: read.time, track, cluster: 0 })));
      }
      cues.push(...read.entries.map((entry) => ({ ...entry, cluster: clusters.length })));
      clusters.push({ from: part.content, to: read.end });
    }
  }
  if (!info || !tracks || clusters.length === 0) {
    return null;
  }

  let scale = DEFAULT_SCALE;
  const infoContent: number[] = [];
  for (const field of children(bytes, info)) {
    if (field.id === TIMESTAMP_SCALE) {
      scale = readUint(bytes, field) || DEFAULT_SCALE;
    }
    if (field.id !== DURATION) {
      infoContent.push(...bytes.subarray(field.start, field.end));
    }
  }
  const duration = new Uint8Array(8);
  new DataView(duration.buffer).setFloat64(0, last);
  const newInfo = element(INFO, [...infoContent, ...element(DURATION, [...duration])]);
  const newTracks = element(TRACKS, [...bytes.subarray(tracks.content, tracks.end)]);

  const apart = (CUE_EVERY_MS * 1_000_000) / scale;
  const latest = new Map<number, number>();
  const kept = cues
    .sort((a, b) => a.time - b.time)
    .filter((cue) => {
      const keep = cue.time - (latest.get(cue.track) ?? Number.NEGATIVE_INFINITY) >= apart;
      if (keep) {
        latest.set(cue.track, cue.time);
      }
      return keep;
    });
  const index = (places: number[]) =>
    element(
      CUES,
      kept.flatMap((cue) =>
        element(CUE_POINT, [
          ...element(CUE_TIME, uint(cue.time)),
          ...element(CUE_TRACK_POSITIONS, [
            ...element(CUE_TRACK, uint(cue.track)),
            ...element(CUE_CLUSTER_POSITION, uint(places[cue.cluster] ?? 0)),
          ]),
        ]),
      ),
    );
  // Every number of the index takes eight bytes, so its length is known before the places are.
  const before = newInfo.length + newTracks.length + index([]).length;
  const clusterHead = head(CLUSTER, 0).length;
  const places: number[] = [];
  let place = before;
  for (const cluster of clusters) {
    places.push(place);
    place += clusterHead + cluster.to - cluster.from;
  }
  const own = (content: number[]) => new Uint8Array(content);
  return {
    parts: [
      { from: header.start, to: header.end },
      own([...head(SEGMENT, place), ...newInfo, ...newTracks, ...index(places)]),
      ...clusters.flatMap((cluster) => [own(head(CLUSTER, cluster.to - cluster.from)), cluster]),
    ],
    durationMs: Math.round((last * scale) / 1_000_000),
  };
}
