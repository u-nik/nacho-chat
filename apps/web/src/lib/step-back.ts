import type { NavigateFn, RouterHistory } from "@tanstack/react-router";
import { createStore } from "zustand/vanilla";

// If the step never arrives, nothing waits for it forever.
const ARRIVAL_LIMIT_MS = 1000;

// The client's own step back, which takes the entry of a closed layer off the history (use-layer-history.ts), while it
// is on its way. Not in the app shell: on sign-out the shell goes, and the step still arrives.
let arrival: Promise<void> | null = null;

// The navigations that wait for the step: the person is on the way to another page, and the router does not know it yet.
export const heldNavigations = createStore<{ count: number }>(() => ({ count: 0 }));

export function steppingBack(): boolean {
  return arrival !== null;
}

// Goes back one entry without asking a blocker. The browser carries the step out later, not at once; the promise is
// kept once it has arrived. Whoever hears of the arrival from the history itself still finds `steppingBack()` true.
export function stepBack(history: RouterHistory): Promise<void> {
  const from = history.location.state.__TSR_index;
  const arrived = new Promise<void>((resolve) => {
    const settle = () => {
      stop();
      clearTimeout(limit);
      resolve();
    };
    const stop = history.subscribe(({ action, location }) => {
      if (action.type !== "PUSH" && action.type !== "REPLACE" && location.state.__TSR_index !== from) {
        settle();
      }
    });
    const limit = setTimeout(settle, ARRIVAL_LIMIT_MS);
  });
  arrival = arrived.then(() => {
    arrival = null;
  });
  history.back({ ignoreBlocker: true });
  return arrival;
}

// A navigation while the step is on its way would be undone by it: the browser goes back from the new entry too, and
// the person is on the page again that they were led away from. So it waits until the step has arrived.
export function afterStepBack(navigate: NavigateFn): NavigateFn {
  return (options) => {
    if (arrival === null) {
      return navigate(options);
    }
    heldNavigations.setState(({ count }) => ({ count: count + 1 }));
    return arrival.then(() => {
      const done = navigate(options);
      // Only now: from here on the router says that it is on the way.
      heldNavigations.setState(({ count }) => ({ count: count - 1 }));
      return done;
    });
  };
}
