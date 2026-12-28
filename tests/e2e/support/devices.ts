import type { Page } from "@playwright/test";

/** From its next load on, the page keeps what it gets of microphone, camera and screen, copies included. */
export async function watchDevices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { nachoE2eTracks: tracks });
    for (const ask of ["getUserMedia", "getDisplayMedia"] as const) {
      const original = navigator.mediaDevices[ask].bind(navigator.mediaDevices);
      navigator.mediaDevices[ask] = async (constraints) => {
        const stream = await original(constraints);
        tracks.push(...stream.getTracks());
        return stream;
      };
    }
    const { clone } = MediaStreamTrack.prototype;
    MediaStreamTrack.prototype.clone = function (this: MediaStreamTrack) {
      const copy = clone.call(this);
      tracks.push(copy);
      return copy;
    };
  });
}

/** One device goes away, as when a headset is unplugged; the others stay. Goes with `watchDevices`. */
export function unplug(page: Page, kind: "audio" | "video"): Promise<void> {
  return page.evaluate((gone) => {
    const { nachoE2eTracks } = window as unknown as { nachoE2eTracks: MediaStreamTrack[] };
    for (const track of nachoE2eTracks.filter((entry) => entry.kind === gone && entry.readyState === "live")) {
      track.stop();
      // The browser reports it only for a device that goes away by itself.
      track.dispatchEvent(new Event("ended"));
    }
  }, kind);
}

/**
 * From its next load on, the page gets an answer to its next question for microphone or camera only once `answer` is
 * called, as from a person who takes their time; later questions pass. `answer` returns when the page has the devices.
 */
export async function holdDevices(page: Page): Promise<{ hold: () => Promise<void>; answer: () => Promise<void> }> {
  await page.addInitScript(() => {
    let held: Promise<void> | null = null;
    let open = () => {};
    let handedOver: Promise<unknown> = Promise.resolve();
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (constraints) => {
      const wait = held;
      held = null;
      if (wait === null) {
        return original(constraints);
      }
      const stream = wait.then(() => original(constraints));
      handedOver = stream;
      return stream;
    };
    Object.assign(window, {
      nachoE2eHold: () => {
        held = new Promise((resolve) => {
          open = resolve;
        });
      },
      nachoE2eAnswer: async () => {
        open();
        await handedOver;
      },
    });
  });
  type Held = { nachoE2eHold: () => void; nachoE2eAnswer: () => Promise<void> };
  return {
    hold: () => page.evaluate(() => (window as unknown as Held).nachoE2eHold()),
    answer: () => page.evaluate(() => (window as unknown as Held).nachoE2eAnswer()),
  };
}

/** The devices the page uses now, as `audio` for the microphone and `video` for camera and screen. */
export function usedDevices(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const { nachoE2eTracks } = window as unknown as { nachoE2eTracks: MediaStreamTrack[] };
    const kinds = nachoE2eTracks.filter((track) => track.readyState === "live").map((track) => track.kind);
    return [...new Set(kinds)].sort();
  });
}
