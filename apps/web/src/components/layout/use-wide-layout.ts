import { useMediaQuery } from "./use-media-query";

// Tailwind's `md` breakpoint: from here on the columns sit side by side.
const WIDE = "(min-width: 48rem)";

// Whether the window is wide enough for columns side by side. Below that, the app has one column: the Space rail and
// the sidebar are in a drawer, the thread lies over the conversation. Crossing the width changes the arrangement, not
// what is mounted.
export function useWideLayout(): boolean {
  return useMediaQuery(WIDE);
}
