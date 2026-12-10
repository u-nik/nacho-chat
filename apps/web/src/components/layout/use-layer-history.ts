import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { flushSync } from "react-dom";
import { historyStep, layerStore, topLayer } from "@/lib/layers";

// If the step back that removes an entry never arrives, the history does not wait for it forever.
const SETTLE_LIMIT_MS = 1000;

// The browser's back button, and the back gesture, close the topmost layer (dialog, sheet, navigation drawer) instead of
// leaving the view: while a layer is open, the history has an entry of its own for it, with the same address and
// `layer` in its state. Placed once in the app shell.
export function useLayerHistory(): void {
  const router = useRouter();
  useEffect(() => {
    const history = router.history;
    // A step back of our own is on its way.
    let waiting = false;
    let forward = false;
    let scheduled: number | undefined;
    let limit: number | undefined;

    // While a blocker decides about a step (unsaved input), the router still names the entry it came from, the browser
    // is already elsewhere: nothing is added or removed in between.
    const between = () => window.history.state?.__TSR_index !== history.location.state.__TSR_index;

    const settled = () => {
      waiting = false;
      window.clearTimeout(limit);
    };

    const reconcile = () => {
      scheduled = undefined;
      const step = historyStep({
        open: layerStore.getState().layers.length > 0,
        marked: history.location.state.layer === true,
        settling: waiting || between(),
        forward,
      });
      if (step === "push") {
        void router.navigate({
          to: ".",
          params: true,
          search: true,
          hash: true,
          state: (state) => ({ ...state, layer: true }),
          resetScroll: false,
          ignoreBlocker: true,
        });
      } else if (step === "back") {
        waiting = true;
        limit = window.setTimeout(() => {
          settled();
          schedule();
        }, SETTLE_LIMIT_MS);
        history.back({ ignoreBlocker: true });
      }
    };

    // After whatever else happens in the same turn: a dialog that closes and another that opens, or React's second
    // mount in development, leave one step instead of several.
    const schedule = () => {
      if (scheduled === undefined) {
        scheduled = window.setTimeout(reconcile, 0);
      }
    };

    let index = history.location.state.__TSR_index;
    const stopHistory = history.subscribe(({ action }) => {
      // A step that a blocker turned down is reported too, but the router stays on its entry.
      const moved = history.location.state.__TSR_index !== index;
      index = history.location.state.__TSR_index;
      const popped = action.type === "BACK" || action.type === "FORWARD" || action.type === "GO";
      if (popped && !moved) {
        schedule();
        return;
      }
      if (popped && waiting) {
        settled();
      } else if (popped) {
        // The person went back while a layer was open: it closes, and the page stays where the step led. Whatever it does
        // (closing, asking first) is in place before the history looks again.
        const top = topLayer();
        if (top !== null) {
          flushSync(top.close);
        }
      }
      forward = action.type === "FORWARD" || (action.type === "GO" && action.index > 0);
      schedule();
    });
    const stopLayers = layerStore.subscribe(({ layers }) => {
      // A layer that opens on an entry reached going forward makes it its own: once it closes, the entry goes again.
      if (layers.length > 0) {
        forward = false;
      }
      schedule();
    });
    schedule();
    return () => {
      stopHistory();
      stopLayers();
      window.clearTimeout(scheduled);
      window.clearTimeout(limit);
    };
  }, [router]);
}
