import assert from "node:assert/strict";
import test from "node:test";
import { captureScreen, choseNoScreen, screenOptions, sendCapture } from "../../src/lib/screen-capture.ts";

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0";
// The web view of the desktop app on macOS 27.3, which is Safari's engine without its name.
const DESKTOP_APP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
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
  const max = { width: { max: 1920 }, height: { max: 1080 }, frameRate: 30 };
  assert.deepEqual(screenOptions({}, safari("26.1")).video, max);
  assert.deepEqual(screenOptions({}, DESKTOP_APP).video, max);
  assert.equal(screenOptions({}, safari("17.4.1")).video, true);
});

class Track extends EventTarget {
  readyState = "live";
  constructor(kind) {
    super();
    this.kind = kind;
  }
  // As a script stops it: the browser reports nothing.
  stop() {
    this.readyState = "ended";
  }
  // As the person stops it in the browser's own bar.
  end() {
    this.stop();
    this.dispatchEvent(new Event("ended"));
  }
}

function screen() {
  const [picture, sound] = [new Track("video"), new Track("audio")];
  return { picture, sound, getTracks: () => [picture, sound], getVideoTracks: () => [picture] };
}

test("a screen that the sender stops because it does not get out is a problem, not the person's wish", async () => {
  const late = new Error("not out within 15 seconds");
  const stream = screen();
  const sending = sendCapture(stream, async (track) => {
    track.stop();
    throw late;
  });
  await assert.rejects(sending, late);
});

test("whoever stops the screen in the browser's own bar before it is out hears of no problem", async () => {
  const stream = screen();
  const sending = sendCapture(stream, async () => {
    stream.picture.end();
    throw new Error("the track has ended");
  });
  await sending;
  assert.equal(stream.sound.readyState, "ended");

  const over = screen();
  over.picture.end();
  await sendCapture(over, () => assert.fail("sent a screen that is off"));
  assert.equal(over.sound.readyState, "ended");
});

test("picture and sound are both waited for, even if one of them fails", async () => {
  const stream = screen();
  let out = false;
  const sending = sendCapture(stream, async (track) => {
    if (track === stream.picture) {
      throw new Error("refused");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    out = true;
  });
  await assert.rejects(sending, /refused/);
  assert.equal(out, true);
});

test("whoever cancels the browser's choice has no problem; any other failure is one", () => {
  assert.equal(choseNoScreen(new DOMException("Permission denied", "NotAllowedError")), true);
  assert.equal(choseNoScreen(new DOMException("no source", "NotFoundError")), false);
  assert.equal(choseNoScreen("NotAllowedError"), false);
});

test("a choice that the browser withdraws because the page asks again is no problem, a failed one is", async (t) => {
  const open = [];
  const mediaDevices = {
    getSupportedConstraints: () => ({}),
    getDisplayMedia: () => new Promise((_resolve, reject) => open.push(reject)),
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices, userAgent: DESKTOP_APP },
  });
  t.after(() => Object.defineProperty(globalThis, "navigator", before));
  const aborted = () => new DOMException("The operation was aborted.", "AbortError");

  const [first, second] = [captureScreen(), captureScreen()];
  open[0](aborted());
  await assert.rejects(first, (error) => choseNoScreen(error));
  // Nobody has asked again since: the browser could not capture what the person chose.
  open[1](aborted());
  await assert.rejects(second, (error) => error.name === "AbortError" && !choseNoScreen(error));
});
