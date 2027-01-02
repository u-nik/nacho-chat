import assert from "node:assert/strict";
import test from "node:test";
import { choseNoScreen, screenOptions } from "../../src/lib/screen-capture.ts";

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0";
const safari = (version) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`;

test("a browser that can leave out the page's own sound does so, and may offer the sound of the system", () => {
  const options = screenOptions({ restrictOwnAudio: true }, CHROME);
  assert.deepEqual(options.audio, { restrictOwnAudio: true });
  assert.equal("systemAudio" in options, false);
});

test("any other browser offers no sound of the system, which would send the others their own voices back", () => {
  for (const supported of [{}, { echoCancellation: true }, { restrictOwnAudio: false }]) {
    const options = screenOptions(supported, FIREFOX);
    assert.equal(options.audio, true);
    assert.equal(options.systemAudio, "exclude");
  }
});

test("a screen has at most 1080p, said in the way each browser takes it", () => {
  const ideal = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: 30 };
  assert.deepEqual(screenOptions({}, CHROME).video, ideal);
  assert.deepEqual(screenOptions({}, FIREFOX).video, ideal);
  assert.deepEqual(screenOptions({}, safari("26.1")).video, {
    width: { max: 1920 },
    height: { max: 1080 },
    frameRate: 30,
  });
  assert.equal(screenOptions({}, safari("17.4.1")).video, true);
});

test("whoever cancels the browser's choice has no problem; any other failure is one", () => {
  assert.equal(choseNoScreen(new DOMException("Permission denied", "NotAllowedError")), true);
  assert.equal(choseNoScreen(new DOMException("no source", "NotFoundError")), false);
  assert.equal(choseNoScreen("NotAllowedError"), false);
});
