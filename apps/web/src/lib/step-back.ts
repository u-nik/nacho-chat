import type { NavigateFn, RouterHistory } from "@tanstack/react-router";
import { createStore } from "zustand/vanilla";

// A step that has not arrived by then holds nothing up any longer: it may never come. A page that was merely busy still
// hears of the step first; one that the browser carries out only after that would still undo a navigation.
const ARRIVAL_LIMIT_MS = 1000;

// The client's own step back, which takes the entry of a closed layer off the history (use-layer-history.ts), while it
// is on its way. Not in the app shell: on sign-out the shell goes, and the step still arrives.
let arrival: Promise<void> | null = null;

// The navigations that wait for the step: the person is on the way to another page, and the router does not know it yet.
export const heldNavigations = createStore<{ waiting: readonly (() => void)[] }>(() => ({ waiting: [] }));

export function steppingBack(): boolean {
  return arrival !== null;
}

// They leave the store once they have gone: from then on the router says that it is on the way.
function letGo(): void {
  const { waiting } = heldNavigations.getState();
  for (const go of waiting) {
    go();
  }
  heldNavigations.setState((state) => ({ waiting: state.waiting.slice(waiting.length) }));
}

// Goes back one entry without asking a blocker. The browser carries the step out later, not at once; the promise is
// kept once it has arrived. Whoever hears of the arrival from the history itself still finds `steppingBack()` true.
export function stepBack(history: RouterHistory): Promise<void> {
  const from = history.location.state.__TSR_index;
  const arrived = new Promise<void>((resolve) => {
    const settle = () => {
      stop();
      clearTimeout(limit);
      // Within the history's report, before the router loads the page the step leads to: nobody stays there, and after a
      // sign-out it would ask for what only a session gets.
      letGo();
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
    letGo();
  });
  history.back({ ignoreBlocker: true });
  return arrival;
}

// A navigation while the step is on its way would be undone by it: the browser goes back from the new entry too, and
// the person is on the page again that they were led away from. So it waits until the step has arrived.
export function afterStepBack(navigate: NavigateFn): NavigateFn {
  return (options) =>
    arrival === null
      ? navigate(options)
      : new Promise((resolve) => {
          const go = () => resolve(navigate(options));
          heldNavigations.setState(({ waiting }) => ({ waiting: [...waiting, go] }));
        });
}
