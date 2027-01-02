import { expect, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { addMember, signUp } from "./app.ts";
import { expectConversation, ownMemberId, type Pair, spaceWithTwo } from "./chat.ts";
import type { PageGuard } from "./guard.ts";
import { newPerson } from "./sign-in.ts";

// Chromium hands out its fake microphone, camera and screen without asking.
export const FAKE_DEVICES = {
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--auto-select-desktop-capture-source=Entire screen",
    "--autoplay-policy=no-user-gesture-required",
  ],
};

// The media server needs a moment for the connection; on a busy machine more than the default of five seconds.
export const MEDIA = { timeout: 30_000 };

export function tileOf(page: Page, memberId: string): Locator {
  return page.locator(`[data-testid="call-tile"][data-member-id="${memberId}"]`);
}

export async function expectLive(page: Page): Promise<void> {
  await expect(page.getByTestId("call-stage")).toHaveAttribute("data-status", "live", MEDIA);
}

/** Whoever goes while the other side still sends or receives: livekit-client logs what it can no longer deliver. */
export function allowAbruptLeave(guard: PageGuard): void {
  // A track still on its way reaches the other person after its sender is out; livekit-client drops it.
  guard.allowConsole(/^Tried to add a track for a participant, that's not present\./);
  // The media server closes the data channels before the client has handled the leave.
  guard.allowConsole(/^DataChannel error on \w+: User-Initiated Abort/);
  guard.allowConsole(/^publisher data channel '\w+' closed unexpectedly/);
}

/** The screens a person sees, or only those that stand large or small. */
export function screensOn(page: Page, size?: "large" | "small"): Locator {
  const screens = page.getByTestId("call-screen-share");
  return size === undefined ? screens : screens.and(page.locator(`[data-size="${size}"]`));
}

/** The screen of one person, as somebody in the call sees it. */
export function screenOf(page: Page, memberId: string): Locator {
  return page.locator(`[data-testid="call-screen-share"][data-member-id="${memberId}"]`);
}

/** From its next load on, the page gets a silent microphone; for browsers that were not started with FAKE_DEVICES. */
export async function silentMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
}

/** The person's connection to the media server, which a test cuts and brings back. */
export interface CallConnection {
  /**
   * Until `restore`, every attempt to come back fails; the first one has begun when this returns. With `media`, the pictures
   * and voices are cut as well, and the media server lets the person go.
   */
  cut: (options?: { media: boolean }) => Promise<void>;
  restore: () => void;
}

// How long an attempt to come back takes to fail. livekit-client gives up after ten: failing at once, they would hardly
// last until the media server has let the person go.
const ATTEMPT_MS = 3_000;

interface ConnectionWindow {
  nachoE2eConnections: RTCPeerConnection[];
}

/** To be called before the page loads. */
export async function callConnection(page: Page, guard: PageGuard): Promise<CallConnection> {
  // livekit-client logs every attempt that fails, what it could not agree on with the media server meanwhile, and that the
  // media server no longer knows the person.
  guard.allowConsole(/^Websocket got closed during a \(re\)connection attempt/);
  guard.allowConsole(/^NegotiationError: negotiation timed out/);
  guard.allowConsole(/^Received leave request while trying to \(re\)connect/);
  // `cut` may close the connection while the two are still agreeing on something.
  guard.allowConsole(/^unable to set answer/);
  guard.allowConsole(/^NegotiationError: Failed to execute 'setRemoteDescription'.*signalingState is 'closed'/);
  let down = false;
  let refused = () => {};
  const open = new Set<WebSocketRoute>();
  await page.routeWebSocket(/\/rtc\b/, (socket) => {
    if (down) {
      setTimeout(() => void socket.close(), ATTEMPT_MS);
      refused();
      return;
    }
    socket.connectToServer();
    open.add(socket);
  });
  await page.addInitScript(() => {
    const connections: RTCPeerConnection[] = [];
    Object.assign(window, { nachoE2eConnections: connections });
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        connections.push(this);
      }
    };
  });
  return {
    cut: async ({ media } = { media: false }) => {
      down = true;
      const triedAgain = new Promise<void>((resolve) => {
        refused = resolve;
      });
      if (media) {
        await page.evaluate(() => {
          for (const connection of (window as unknown as ConnectionWindow).nachoE2eConnections) {
            connection.close();
          }
        });
      }
      await Promise.all([...open].map((socket) => socket.close()));
      open.clear();
      await triedAgain;
    },
    restore: () => {
      down = false;
    },
  };
}

export interface Picker {
  /** From now on the choice stays open until `answer`, as with a person who takes their time. */
  hold: () => Promise<void>;
  answer: (choice: "screen" | "cancel") => Promise<void>;
  /** How often the page has asked. */
  asked: () => Promise<number>;
  /** Stops what was chosen last, as "Stop sharing" in the browser's own bar does, or only its picture. */
  stop: (what?: "all" | "picture") => Promise<void>;
  /** The window that was chosen last is minimized, and with `false` is back: its picture is away for as long. */
  minimize: (away?: boolean) => Promise<void>;
}

interface PickerWindow {
  nachoE2ePicker: {
    held: boolean;
    asked: number;
    answer: ((choice: "screen" | "cancel" | "withdrawn") => void) | null;
    chosen: MediaStream | null;
  };
}

/**
 * From its next load on, the page gets a drawn screen that says whose it is instead of the machine's, on request with a
 * tone as the sound of the screen. Without `hold`, the choice is made at once. As in WebKit, a choice that is still open
 * is withdrawn once the page asks again.
 */
export async function fakePicker(page: Page, label: string, { sound = false } = {}): Promise<Picker> {
  await page.addInitScript(
    ({ text, withSound }) => {
      const picker: PickerWindow["nachoE2ePicker"] = { held: false, asked: 0, answer: null, chosen: null };
      Object.assign(window, { nachoE2ePicker: picker });
      const draw = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const context = canvas.getContext("2d");
        let frame = 0;
        const paint = () => {
          if (context !== null) {
            context.fillStyle = "white";
            context.fillRect(0, 0, 1280, 720);
            context.fillStyle = "black";
            context.font = "64px sans-serif";
            context.fillText(`${text} ${frame}`, 64, 128);
          }
          frame += 1;
        };
        paint();
        const stream = canvas.captureStream(10);
        const timer = setInterval(() => {
          paint();
          if (stream.getVideoTracks().every((track) => track.readyState === "ended")) {
            clearInterval(timer);
          }
        }, 100);
        if (withSound) {
          const audio = new AudioContext();
          const tone = audio.createOscillator();
          const out = audio.createMediaStreamDestination();
          tone.connect(out);
          tone.start();
          stream.addTrack(out.stream.getAudioTracks()[0] as MediaStreamTrack);
        }
        return stream;
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        picker.asked += 1;
        picker.answer?.("withdrawn");
        if (picker.held) {
          const choice = await new Promise<"screen" | "cancel" | "withdrawn">((resolve) => {
            picker.answer = resolve;
          });
          if (choice === "withdrawn") {
            throw new DOMException("The operation was aborted.", "AbortError");
          }
          if (choice === "cancel") {
            throw new DOMException("Permission denied", "NotAllowedError");
          }
        }
        picker.chosen = draw();
        return picker.chosen;
      };
    },
    { text: label, withSound: sound },
  );
  return {
    hold: () =>
      page.evaluate(() => {
        (window as unknown as PickerWindow).nachoE2ePicker.held = true;
      }),
    answer: (choice) =>
      page.evaluate((answer) => {
        (window as unknown as PickerWindow).nachoE2ePicker.answer?.(answer);
      }, choice),
    asked: () => page.evaluate(() => (window as unknown as PickerWindow).nachoE2ePicker.asked),
    stop: (what = "all") =>
      page.evaluate((all) => {
        const { chosen } = (window as unknown as PickerWindow).nachoE2ePicker;
        for (const track of (all ? chosen?.getTracks() : chosen?.getVideoTracks()) ?? []) {
          track.stop();
          // The browser says so only if it was not the page that stopped it.
          track.dispatchEvent(new Event("ended"));
        }
      }, what === "all"),
    minimize: (away = true) =>
      page.evaluate(
        (event) => {
          for (const track of (window as unknown as PickerWindow).nachoE2ePicker.chosen?.getVideoTracks() ?? []) {
            track.dispatchEvent(new Event(event));
          }
        },
        away ? "mute" : "unmute",
      ),
  };
}

/** How loud what the page plays of the call is, from 0 (silence) to 1. */
export function loudness(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    for (const element of document.querySelectorAll<HTMLAudioElement>("[data-call-audio]")) {
      if (element.srcObject instanceof MediaStream) {
        audio.createMediaStreamSource(element.srcObject).connect(analyser);
      }
    }
    let loudest = 0;
    const samples = new Float32Array(analyser.fftSize);
    for (let round = 0; round < 10; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      analyser.getFloatTimeDomainData(samples);
      loudest = Math.max(loudest, ...samples.map(Math.abs));
    }
    await audio.close();
    return loudest;
  });
}

export interface Trio extends Pair {
  cleosPage: Page;
  annasId: string;
  bensId: string;
  cleosId: string;
}

/** Anna, Ben and Cleo are in the main channel of a space of Anna's, each with a page of their own. */
export async function spaceWithThree(page: Page, newSession: () => Promise<Page>): Promise<Trio> {
  const cleosPage = await newSession();
  const [pair] = await Promise.all([spaceWithTwo(page, newSession), signUp(cleosPage, newPerson())]);
  await addMember(page, cleosPage, pair.space);
  await page.goto(`/s/${pair.space.slug}/c/${pair.main.id}`);
  await expectConversation(page, pair.main.name);
  await expectConversation(cleosPage, pair.main.name);
  const [annasId, bensId, cleosId] = await Promise.all([
    ownMemberId(page, pair.space),
    ownMemberId(pair.bensPage, pair.space),
    ownMemberId(cleosPage, pair.space),
  ]);
  return { ...pair, cleosPage, annasId, bensId, cleosId };
}

/** The person of the first page starts a call in the open conversation, and the others join it. */
export async function callOf(page: Page, ...others: Page[]): Promise<void> {
  await page.getByTestId("call-start").click();
  await expectLive(page);
  for (const other of others) {
    await other.getByTestId("call-join").click();
    await expectLive(other);
  }
  await expect(page.getByTestId("call-tile")).toHaveCount(others.length + 1, MEDIA);
}
