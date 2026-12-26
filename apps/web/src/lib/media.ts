import { PLAYBACK_RATES, SEEK_SHORT_BELOW_S, SEEK_STEP_S, SEEK_STEP_SHORT_S } from "../constants/clips.ts";
import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";

export type MediaHint = components["schemas"]["FileMediaHint"];

// What the server takes about an audio or video file (`FileCreate.media`); null if nothing is known, or nothing it would
// take. It is a hint for the layout: better none than one that costs the upload.
export function mediaHint(durationS: number, width: number, height: number): MediaHint | null {
  const hint: MediaHint = {};
  const durationMs = Math.round(durationS * 1000);
  if (durationMs >= 1 && durationMs <= LIMITS.mediaDurationMs) {
    hint.durationMs = durationMs;
  }
  if (width >= 1 && height >= 1 && width <= LIMITS.mediaSide && height <= LIMITS.mediaSide) {
    hint.width = Math.round(width);
    hint.height = Math.round(height);
  }
  return hint.durationMs === undefined && hint.width === undefined ? null : hint;
}

// A length or a position as a clock shows it: 0:07, 12:30, 1:02:03. Whole seconds, begun ones do not count.
export function formatClock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(Math.floor(seconds), 0) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

// How long a file plays: what the browser has read from it, until then what whoever uploaded it said. Some files say
// that they never end; 0 if nobody knows.
export function shownDuration(read: number, hintMs: number | null): number {
  return Number.isFinite(read) && read > 0 ? read : (hintMs ?? 0) / 1000;
}

export function nextRate(rate: number): number {
  const at = PLAYBACK_RATES.indexOf(rate);
  return PLAYBACK_RATES[(at + 1) % PLAYBACK_RATES.length] ?? 1;
}

// Where an arrow key leads from here; null for every other key. The range input itself would only move by a tenth of a
// second.
export function seekByKey(key: string, position: number, duration: number): number | null {
  const step = duration < SEEK_SHORT_BELOW_S ? SEEK_STEP_SHORT_S : SEEK_STEP_S;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return Math.min(position + step, duration);
    case "ArrowLeft":
    case "ArrowDown":
      return Math.max(position - step, 0);
    default:
      return null;
  }
}

// The rows that are rendered: those in view, and the one that plays, however far it was scrolled away. Taken out of the
// page, it would fall silent.
export function withPlayingRow(rendered: readonly number[], playing: number): number[] {
  return playing < 0 || rendered.includes(playing)
    ? [...rendered]
    : [...rendered, playing].sort((one, other) => one - other);
}
