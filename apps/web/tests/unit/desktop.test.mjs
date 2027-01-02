import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { runInNewContext } from "node:vm";
import { allowDevices, inDesktopApp, offersDevices, onDesktopRequest } from "../../src/lib/desktop.ts";

// The app's end of the bridge, as the app puts it into its window (apps/desktop/src-tauri/src/shell.rs, bridge).
const BRIDGE = readFileSync(new URL("../../../desktop/src-tauri/src/bridge.js", import.meta.url), "utf8");
const ORIGIN = "https://chat.example.com";

// Puts the page into an app that names these devices and answers its commands with `invoke`.
function openIn(media, invoke = async () => null) {
  const window = { location: { origin: ORIGIN }, __TAURI_INTERNALS__: { invoke } };
  window.top = window;
  const script = BRIDGE.replaceAll("__NACHO_ORIGIN__", JSON.stringify(ORIGIN)).replaceAll(
    "__NACHO_MEDIA__",
    JSON.stringify(media),
  );
  runInNewContext(script, { window, navigator: {}, setTimeout, Date });
  globalThis.nachoDesktop = window.nachoDesktop;
  return window;
}

afterEach(() => {
  delete globalThis.nachoDesktop;
});

test("a browser offers everything and asks the person itself", async () => {
  assert.equal(inDesktopApp(), false);
  assert.equal(offersDevices("microphone", "camera"), true);
  assert.equal(offersDevices("screen"), true);
  assert.equal(await allowDevices(), true);
});

test("the app offers what its devices are enough for", () => {
  openIn(["microphone", "camera"]);
  assert.equal(inDesktopApp(), true);
  assert.equal(offersDevices("microphone"), true);
  assert.equal(offersDevices("microphone", "camera"), true);
  openIn(["microphone"]);
  assert.equal(offersDevices("microphone"), true);
  assert.equal(offersDevices("microphone", "camera"), false);
});

test("the app offers the screen only where it names it, whatever its devices are enough for", () => {
  // An app from before #372, or on a system where nobody has tried it.
  openIn(["microphone", "camera"]);
  assert.equal(offersDevices("screen"), false);
  openIn(["microphone", "camera", "screen"]);
  assert.equal(offersDevices("screen"), true);
  assert.equal(offersDevices("microphone", "camera"), true);
});

test("an app that names no devices offers nothing, and neither does one from before the field", () => {
  const { nachoDesktop } = openIn([]);
  assert.equal("media" in nachoDesktop, false);
  assert.equal("requestMedia" in nachoDesktop, false);
  assert.equal(inDesktopApp(), true);
  assert.equal(offersDevices("microphone"), false);
  assert.equal(offersDevices("screen"), false);
});

test("the page may open a device once the app has said yes", async () => {
  const asked = [];
  let answer = true;
  openIn(["microphone", "camera"], async (command) => {
    asked.push(command);
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  });
  assert.equal(await allowDevices(), true);
  answer = false;
  assert.equal(await allowDevices(), false);
  // Anything but a clear yes is a no.
  for (answer of [null, "true", 1, new Error("not allowed by ACL")]) {
    assert.equal(await allowDevices(), false, String(answer));
  }
  assert.deepEqual(new Set(asked), new Set(["desktop_media"]));
  assert.equal(asked.length, 6);
});

test("that the window was closed reaches a page that listens, and no page that starts later", async () => {
  const app = openIn(["microphone", "camera"]);
  const command = { type: "command", command: "switcher" };
  // Both before the page listens: only the command waits for it.
  app.__nachoDesktopDeliver({ type: "closed" });
  app.__nachoDesktopDeliver(command);
  const heard = [];
  const stop = onDesktopRequest((request) => heard.push(request));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(heard, [command]);
  app.__nachoDesktopDeliver({ type: "closed" });
  assert.deepEqual(heard, [command, { type: "closed" }]);
  stop();
});
