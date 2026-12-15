import { useLayoutEffect, useRef } from "react";
import { openLayer } from "@/lib/layers";

// While the layer is open, it is on the stack from whose top the browser's back button closes (src/lib/layers.ts).
// Before paint, so that a step back right after opening already finds it.
export function useLayer(open: boolean, close: () => void): void {
  const latestClose = useRef(close);
  useLayoutEffect(() => {
    latestClose.current = close;
  });
  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    return openLayer({ close: () => latestClose.current() });
  }, [open]);
}
