import assert from "node:assert/strict";
import { test } from "node:test";
import { finishedClip } from "../../src/lib/clip-file.ts";
import { measureMp4 } from "../../src/lib/clip-mp4.ts";
import { indexWebm } from "../../src/lib/clip-webm.ts";

const join = (...parts) => new Uint8Array(parts.flatMap((part) => [...part]));
const text = (value) => [...value].map((letter) => letter.charCodeAt(0));
const u16 = (value) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value) => [...u16(Math.floor(value / 65536)), ...u16(value % 65536)];

// The file that the parts make, like the Blob they go into.
const assembled = (recording, parts) =>
  join(...parts.map((part) => (part instanceof Uint8Array ? part : recording.subarray(part.from, part.to))));

// --- WebM -----------------------------------------------------------------------------------------------------------

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const INFO = [0x15, 0x49, 0xa9, 0x66];
const TRACKS = [0x16, 0x54, 0xae, 0x6b];
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];
const CUES = [0x1c, 0x53, 0xbb, 0x6b];
const KEYFRAME = 0x80;

const element = (id, ...content) => {
  const body = content.flat();
  return [...id, 0x10 | Math.floor(body.length / 2 ** 24), ...u32(body.length).slice(1), ...body];
};
// As a recording that still runs writes it: without its length.
const open = (id, ...content) => [...id, 0xff, ...content.flat()];
const track = (number, type) => element([0xae], element([0xd7], [number]), element([0x83], [type]));
const block = (number, time, flags = 0, content = [1, 2, 3]) =>
  element([0xa3], [0x80 | number, ...u16(time), flags, ...content]);
const cluster = (wrap, time, ...blocks) => wrap(CLUSTER, element([0xe7], u16(time)), ...blocks);
const recorded = (tracks, ...clusters) =>
  join(
    element(EBML, element([0x42, 0x82], text("webm"))),
    open(
      SEGMENT,
      element(INFO, element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])),
      element(TRACKS, ...tracks),
      ...clusters,
    ),
  );

// Reads a file whose lengths are all written: the elements between two places.
function elements(bytes, from = 0, to = bytes.length) {
  const found = [];
  for (let at = from; at < to; ) {
    const start = at;
    const idLength = Math.clz32(bytes[at]) - 23;
    const id = [...bytes.subarray(at, at + idLength)];
    at += idLength;
    const sizeLength = Math.clz32(bytes[at]) - 23;
    let size = bytes[at] & (0xff >> sizeLength);
    for (let i = 1; i < sizeLength; i += 1) {
      size = size * 256 + bytes[at + i];
    }
    at += sizeLength;
    assert.ok(at + size <= to, "an element ends inside of what it lies in");
    found.push({
      id: id.map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      start,
      content: at,
      end: at + size,
    });
    at += size;
  }
  return found;
}
const inside = (bytes, parent) => elements(bytes, parent.content, parent.end);
const named = (list, id) =>
  list.filter((entry) => entry.id === id.map((byte) => byte.toString(16).padStart(2, "0")).join(""));
const number = (bytes, entry) => bytes.subarray(entry.content, entry.end).reduce((sum, byte) => sum * 256 + byte, 0);

function readIndexed(bytes) {
  const [header, segment, ...rest] = elements(bytes);
  assert.equal(rest.length, 0);
  assert.equal(header.start, 0);
  const parts = inside(bytes, segment);
  const [info] = named(parts, INFO);
  const [duration] = named(inside(bytes, info), [0x44, 0x89]);
  const cues = inside(bytes, named(parts, CUES)[0]).map((point) => {
    const [time, positions] = inside(bytes, point);
    const [on, at] = inside(bytes, positions);
    const place = segment.content + number(bytes, at);
    assert.ok(
      named(parts, CLUSTER).some((entry) => entry.start === place),
      "a place in the index is the beginning of a cluster",
    );
    return {
      time: number(bytes, time),
      track: number(bytes, on),
      cluster: named(parts, CLUSTER).findIndex((entry) => entry.start === place),
    };
  });
  return {
    duration: new DataView(bytes.buffer, bytes.byteOffset + duration.content, 8).getFloat64(0),
    cues,
    clusters: named(parts, CLUSTER).map((entry) => [...bytes.subarray(entry.content, entry.end)]),
  };
}

test("a WebM recording of sound gets its duration and an index of its clusters", () => {
  const blocks = [
    [block(1, 0), block(1, 500)],
    [block(1, 0), block(1, 700)],
    [block(1, 0), block(1, 900)],
  ];
  for (const wrap of [element, open]) {
    const recording = recorded(
      [track(1, 2)],
      cluster(wrap, 0, ...blocks[0]),
      cluster(wrap, 1000, ...blocks[1]),
      cluster(wrap, 2000, ...blocks[2]),
    );
    const indexed = indexWebm(recording);
    assert.equal(indexed.durationMs, 2900);
    const file = readIndexed(assembled(recording, indexed.parts));
    assert.equal(file.duration, 2900);
    assert.deepEqual(file.cues, [
      { time: 0, track: 1, cluster: 0 },
      { time: 1000, track: 1, cluster: 1 },
      { time: 2000, track: 1, cluster: 2 },
    ]);
    // What was recorded is all there, byte for byte.
    assert.deepEqual(
      file.clusters,
      blocks.map((list, at) => [...element([0xe7], u16(at * 1000)), ...list.flat()]),
    );
  }
});

test("in a WebM recording with a picture, a jump lands on a keyframe, and every track begins with the file", () => {
  const recording = recorded(
    [track(1, 2), track(2, 1)],
    cluster(open, 0, block(1, 0), block(2, 40, KEYFRAME), block(2, 80), block(2, 400, KEYFRAME)),
    cluster(open, 1000, block(1, 0), block(2, 10), block(2, 200, KEYFRAME)),
    cluster(open, 2000, block(1, 0), block(2, 10), block(1, 600)),
  );
  const indexed = indexWebm(recording);
  assert.equal(indexed.durationMs, 2600);
  // At least a second apart: the keyframes at 40 and at 400 are left out.
  assert.deepEqual(readIndexed(assembled(recording, indexed.parts)).cues, [
    { time: 0, track: 1, cluster: 0 },
    { time: 0, track: 2, cluster: 0 },
    { time: 1200, track: 2, cluster: 1 },
  ]);
});

// --- MP4 ------------------------------------------------------------------------------------------------------------

const box = (type, ...content) => {
  const body = content.flat();
  return [...u32(8 + body.length), ...text(type), ...body];
};
const WRONG = 7;
const mvhd = box("mvhd", u32(0), u32(0), u32(0), u32(1000), u32(WRONG), new Array(80).fill(0));
const trak = (id, scale) =>
  box(
    "trak",
    box("tkhd", u32(3), u32(0), u32(0), u32(id), u32(0), u32(WRONG), new Array(60).fill(0)),
    box("mdia", box("mdhd", u32(0), u32(0), u32(0), u32(scale), u32(WRONG), u32(0))),
  );
const trex = (id, sample) => box("trex", u32(0), u32(id), u32(1), u32(sample), u32(0), u32(0));
const moov = (...mvex) => box("moov", mvhd, trak(1, 48_000), trak(2, 90_000), box("mvex", ...mvex));
// A piece: for each track where it begins and how long its samples are; a number of samples takes the usual length.
const moof = (...runs) =>
  box(
    "moof",
    ...runs.map(({ id, begins, samples }) =>
      box(
        "traf",
        box("tfhd", u32(0x020000), u32(id)),
        box("tfdt", u32(0), u32(begins)),
        typeof samples === "number"
          ? box("trun", u32(0x1), u32(samples), u32(0))
          : box(
              "trun",
              u32(0x301),
              u32(samples.length),
              u32(0),
              ...samples.map((length) => [...u32(length), ...u32(9)]),
            ),
      ),
    ),
  );
const pieces = (...runs) => runs.flatMap((run) => [...moof(...run), ...box("mdat", [1, 2, 3, 4])]);

function boxes(bytes, from = 0, to = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const found = [];
  for (let at = from; at < to; at += view.getUint32(at)) {
    assert.ok(at + view.getUint32(at) <= to, "a box ends inside of what it lies in");
    found.push({
      type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)),
      content: at + 8,
      end: at + view.getUint32(at),
    });
  }
  return found;
}

test("an MP4 recording states its length once, and no longer the wrong one of each track", () => {
  const recording = join(
    box("ftyp", text("isom")),
    moov(trex(1, 1024), trex(2, 3000)),
    pieces(
      [
        { id: 1, begins: 0, samples: 47 },
        { id: 2, begins: 0, samples: [3000, 6000] },
      ],
      // The sound ends after 2 s, the picture after 2.5 s.
      [
        { id: 1, begins: 48_128, samples: 46 },
        { id: 2, begins: 90_000, samples: [45_000, 90_000] },
      ],
    ),
    box("mfra", [1, 2, 3]),
  );
  const measured = measureMp4(recording);
  assert.equal(measured.durationMs, 2500);
  const file = assembled(recording, measured.parts);
  const view = new DataView(file.buffer);
  const top = boxes(file);
  assert.deepEqual(
    top.map((entry) => entry.type),
    ["ftyp", "moov", "moof", "mdat", "moof", "mdat"],
  );
  const [movie, sound, picture, extends_] = boxes(file, top[1].content, top[1].end);
  assert.equal(view.getUint32(movie.content + 12), 1000);
  assert.equal(view.getUint32(movie.content + 16), 0);
  for (const entry of [sound, picture]) {
    const [header, media] = boxes(file, entry.content, entry.end);
    assert.equal(view.getUint32(header.content + 20), 0);
    const [mediaHeader] = boxes(file, media.content, media.end);
    assert.ok(view.getUint32(mediaHeader.content + 12) > 0, "the units per second stay");
    assert.equal(view.getUint32(mediaHeader.content + 16), 0);
  }
  const [stated, ...rest] = boxes(file, extends_.content, extends_.end);
  assert.equal(stated.type, "mehd");
  assert.equal(view.getUint32(stated.content + 4), 2500);
  assert.deepEqual(
    rest.map((entry) => entry.type),
    ["trex", "trex"],
  );
  // Sound and picture are all there.
  assert.deepEqual(
    [...file.subarray(top[2].content - 8)],
    [...recording.subarray(recording.length - 11 - (file.length - top[2].content + 8), recording.length - 11)],
  );
});

test("a length that an MP4 recording states already is replaced", () => {
  const recording = join(
    box("ftyp", text("isom")),
    moov(trex(1, 1024), box("mehd", u32(0), u32(99)), trex(2, 3000)),
    pieces([{ id: 1, begins: 0, samples: [48_000] }]),
  );
  const measured = measureMp4(recording);
  assert.equal(measured.durationMs, 1000);
  const file = assembled(recording, measured.parts);
  const [, movie] = boxes(file);
  const extends_ = boxes(file, movie.content, movie.end).at(-1);
  const lengths = boxes(file, extends_.content, extends_.end).filter((entry) => entry.type === "mehd");
  assert.deepEqual(
    lengths.map((entry) => new DataView(file.buffer).getUint32(entry.content + 4)),
    [1000],
  );
});

test("an MP4 file that is not in pieces, or whose samples are found by their place in the file, stays as it is", () => {
  const whole = join(box("ftyp", text("isom")), box("moov", mvhd, trak(1, 48_000)), box("mdat", [1, 2]));
  assert.equal(measureMp4(whole), null);
  const placed = join(
    box("ftyp", text("isom")),
    moov(trex(1, 1024)),
    box("moof", box("traf", box("tfhd", u32(0x000001), u32(1), u32(0), u32(0)), box("trun", u32(0), u32(4)))),
  );
  assert.equal(measureMp4(placed), null);
});

// --- Both -----------------------------------------------------------------------------------------------------------

test("a recording that breaks off anywhere is read as far as it goes, or stays as it is", () => {
  const webm = recorded(
    [track(1, 2)],
    cluster(open, 0, block(1, 0), block(1, 500)),
    cluster(element, 1000, block(1, 0)),
  );
  const mp4 = join(
    box("ftyp", text("isom")),
    moov(trex(1, 1024), trex(2, 3000)),
    pieces([{ id: 1, begins: 0, samples: 47 }], [{ id: 1, begins: 48_128, samples: [1024, 1024] }]),
  );
  for (const [recording, read] of [
    [webm, indexWebm],
    [mp4, measureMp4],
  ]) {
    for (let end = 0; end < recording.length; end += 1) {
      const result = read(recording.slice(0, end));
      assert.ok(result === null || result.durationMs >= 0);
    }
  }
  assert.equal(indexWebm(mp4), null);
  assert.equal(measureMp4(webm), null);
  assert.equal(indexWebm(new Uint8Array(text("<!doctype html><p>A page</p>"))), null);
  assert.equal(measureMp4(new Uint8Array(text("<!doctype html><p>A page</p>"))), null);
});

test("the finished clip is a file of the same type; what cannot be read stays as it was recorded", async () => {
  const recording = recorded([track(1, 2)], cluster(open, 0, block(1, 0), block(1, 1500)));
  const finished = await finishedClip(new Blob([recording], { type: "audio/webm" }));
  assert.equal(finished.durationMs, 1500);
  assert.equal(finished.content.type, "audio/webm");
  assert.equal(readIndexed(new Uint8Array(await finished.content.arrayBuffer())).duration, 1500);

  const other = new Blob(["something else"], { type: "audio/webm" });
  assert.deepEqual(await finishedClip(other), { content: other, durationMs: null });
});
