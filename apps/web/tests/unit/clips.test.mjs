import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLIP_AUDIO_BITS_PER_SECOND,
  CLIP_MAX_BYTES,
  CLIP_MAX_MS,
  CLIP_VIDEO_BITS_PER_SECOND,
} from "../../src/constants/clips.ts";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  clipFailure,
  clipFormat,
  clipName,
  clipTimeLeft,
  clipWarning,
  conversationsWithClips,
} from "../../src/lib/clips.ts";

// What the browsers of the experiment record (specification 3.7).
const CHROME = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4;codecs=opus", "audio/webm;codecs=opus"].concat([
  "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01F,opus",
  "video/webm;codecs=vp8,opus",
]);
const CHROMIUM = CHROME.filter((type) => !type.includes("mp4a"));
const FIREFOX = CHROME.filter((type) => type.includes("webm"));

test("a clip is MP4 where the browser records it, with AAC before Opus, and WebM otherwise", () => {
  const formatIn = (types, kind) => clipFormat(kind, (type) => types.includes(type));
  assert.deepEqual(formatIn(CHROME, "audio"), {
    type: "audio/mp4",
    mimeType: "audio/mp4;codecs=mp4a.40.2",
    extension: "m4a",
  });
  assert.equal(formatIn(CHROME, "video").mimeType, "video/mp4;codecs=avc1.42E01F,mp4a.40.2");
  assert.equal(formatIn(CHROMIUM, "audio").mimeType, "audio/mp4;codecs=opus");
  assert.equal(formatIn(CHROMIUM, "video").mimeType, "video/mp4;codecs=avc1.42E01F,opus");
  assert.deepEqual(formatIn(FIREFOX, "audio"), {
    type: "audio/webm",
    mimeType: "audio/webm;codecs=opus",
    extension: "webm",
  });
  assert.equal(formatIn(FIREFOX, "video").type, "video/webm");
});

test("what one of the browsers does not play is not offered", () => {
  for (const type of [
    "audio/ogg;codecs=opus",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=av1,opus",
    "video/mp4;codecs=vp9,opus",
  ]) {
    assert.equal(
      clipFormat("audio", (candidate) => candidate === type),
      null,
    );
    assert.equal(
      clipFormat("video", (candidate) => candidate === type),
      null,
    );
  }
});

test("the longest clip stays below the largest file", () => {
  const bytes = ((CLIP_AUDIO_BITS_PER_SECOND + CLIP_VIDEO_BITS_PER_SECOND) / 8) * (CLIP_MAX_MS / 1000);
  assert.ok(bytes < 0.8 * LIMITS.fileSize);
  // With what still comes after the recording was ended: another second, and the index.
  assert.ok(CLIP_MAX_BYTES + 2 * 1024 * 1024 < LIMITS.fileSize);
});

test("the name of a clip says what it is and when it was recorded", () => {
  assert.equal(clipName("audio", "m4a", new Date(2026, 0, 2, 3, 4, 5)), "audio-2026-01-02-03-04-05.m4a");
  assert.equal(clipName("video", "webm", new Date(2026, 11, 26, 23, 59, 0)), "video-2026-12-26-23-59-00.webm");
});

test("the browser's refusals become reasons a person can act on", () => {
  const failed = (name) => clipFailure(new DOMException("", name));
  assert.equal(failed("NotAllowedError"), "denied");
  assert.equal(failed("NotFoundError"), "missing");
  assert.equal(failed("NotReadableError"), "busy");
  assert.equal(failed("InvalidStateError"), "unknown");
  assert.equal(clipFailure("anything"), "unknown");
  assert.equal(clipFailure(Object.assign(new Error(""), { name: "toString" })), "unknown");
});

test("the time left ends at zero, and is announced with a minute and with ten seconds to go", () => {
  assert.equal(clipTimeLeft(0), CLIP_MAX_MS);
  assert.equal(clipTimeLeft(CLIP_MAX_MS + 400), 0);
  assert.deepEqual([CLIP_MAX_MS, 60_001, 60_000, 10_001, 10_000, 0].map(clipWarning), [
    null,
    null,
    60_000,
    60_000,
    10_000,
    10_000,
  ]);
});

test("a conversation with clips on its composer and on a thread's counts once", () => {
  const at = (key, conversationId) => ({ place: { key, spaceId: "s1", conversationId } });
  assert.deepEqual(conversationsWithClips({ c1: at("c1", "c1"), "c1:m1": at("c1:m1", "c1"), c2: at("c2", "c2") }), [
    { spaceId: "s1", conversationId: "c1" },
    { spaceId: "s1", conversationId: "c2" },
  ]);
});
