import { useMediaQuery } from "./use-media-query";

// Tailwind's `pointer-coarse` variant: the primary input is a finger, not a mouse or a trackpad.
const COARSE = "(pointer: coarse)";

// Whether the person points with a finger: then nothing depends on hovering, and targets are at least 44 px.
export function useCoarsePointer(): boolean {
  return useMediaQuery(COARSE);
}
