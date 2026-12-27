import { create } from "zustand";

interface Playback {
  // The file that plays in this tab, null if none does.
  fileId: string | null;
  // How it plays: what the person chooses on one player goes for all of them, until the page is reloaded.
  rate: number;
  volume: number;
  muted: boolean;
}

// What plays in this tab: at most one at a time (specification 3.11).
export const usePlaybackStore = create<Playback>(() => ({ fileId: null, rate: 1, volume: 1, muted: false }));

let playing: HTMLMediaElement | null = null;

// The element begins to play: whatever played before stops. `fileId`: the file of a message; null for a clip on the
// composer.
export function claimPlayback(element: HTMLMediaElement, fileId: string | null): void {
  if (playing !== null && playing !== element) {
    playing.pause();
  }
  playing = element;
  usePlaybackStore.setState({ fileId });
}

// The element has stopped or is gone.
export function releasePlayback(element: HTMLMediaElement): void {
  if (playing === element) {
    playing = null;
    usePlaybackStore.setState({ fileId: null });
  }
}

export function pausePlayback(): void {
  playing?.pause();
}

export function isPlaying(): boolean {
  return playing !== null;
}
