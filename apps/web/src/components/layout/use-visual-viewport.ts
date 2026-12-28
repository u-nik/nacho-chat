import { useEffect } from "react";
import { viewportFrame } from "@/lib/viewport";

// Keeps the app shell in the visible part of the window (`--app-top`, `--app-height` in globals.css): when the on-screen
// keyboard opens, the composer stays above it, and the history keeps its end in view. While the keyboard is open, the
// html element carries `data-keyboard="open"`: the bottom edge of the device's frame is covered then; and while the
// visible part is as low as a low window, `data-low`, for the variant `low`. Placed once in the app shell.
export function useVisualViewport(): void {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const shown = viewportFrame(window.innerHeight, viewport ?? null);
      if (shown === null) {
        root.style.removeProperty("--app-top");
        root.style.removeProperty("--app-height");
        delete root.dataset.keyboard;
        delete root.dataset.low;
        return;
      }
      root.style.setProperty("--app-top", `${shown.top}px`);
      root.style.setProperty("--app-height", `${shown.height}px`);
      if (shown.keyboard) {
        root.dataset.keyboard = "open";
      } else {
        delete root.dataset.keyboard;
      }
      if (shown.low) {
        root.dataset.low = "";
      } else {
        delete root.dataset.low;
      }
    };
    const schedule = () => {
      if (frame === 0) {
        frame = window.requestAnimationFrame(apply);
      }
    };
    apply();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.style.removeProperty("--app-top");
      root.style.removeProperty("--app-height");
      delete root.dataset.keyboard;
      delete root.dataset.low;
    };
  }, []);
}
