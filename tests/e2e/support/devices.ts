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

/** The devices the page uses now, as `audio` for the microphone and `video` for camera and screen. */
export function usedDevices(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const { nachoE2eTracks } = window as unknown as { nachoE2eTracks: MediaStreamTrack[] };
    const kinds = nachoE2eTracks.filter((track) => track.readyState === "live").map((track) => track.kind);
    return [...new Set(kinds)].sort();
  });
}
