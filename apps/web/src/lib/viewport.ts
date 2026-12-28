// Below this, what the visual viewport lacks of the window is a browser bar, not the on-screen keyboard.
const KEYBOARD_MIN_PX = 120;
// Pinch zoom also makes the visual viewport smaller; the layout must not shrink along with it.
const ZOOM_TOLERANCE = 0.01;
// The height below which the variant `low` in globals.css applies.
const LOW_PX = 480;

export interface ViewportFrame {
  // Where the visible part of the window starts and how tall it is, in CSS pixels of the layout.
  top: number;
  height: number;
  // The on-screen keyboard covers the lower part of the window.
  keyboard: boolean;
  // There is as little room as in a low window, whatever takes it.
  low: boolean;
}

interface VisualViewportLike {
  height: number;
  offsetTop: number;
  scale: number;
}

// The part of the window that the app fills: on a phone the on-screen keyboard can take the lower part without the
// window becoming smaller (Safari on iOS), and the composer must stay above it. Null: the layout follows the window
// (no visual viewport, or the person is zooming).
export function viewportFrame(windowHeight: number, viewport: VisualViewportLike | null): ViewportFrame | null {
  if (viewport === null || Math.abs(viewport.scale - 1) > ZOOM_TOLERANCE) {
    return null;
  }
  const top = Math.max(0, viewport.offsetTop);
  const height = Math.max(0, Math.min(viewport.height, windowHeight - top));
  const keyboard = windowHeight - viewport.height >= KEYBOARD_MIN_PX;
  return { top, height, keyboard, low: height < LOW_PX };
}
