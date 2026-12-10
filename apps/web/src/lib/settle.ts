// What a search asks the server for is what was typed once the typing rests: otherwise every keystroke is a call
// (specification 5.12). The rule lives here without React; `useSettled` (src/lib/use-settled.ts) drives it.

export interface Settler<T> {
  // What is typed now. Once it has stayed for the delay, `settle` gets it; if it is what was passed on last, nothing
  // is waited for and nothing passed on.
  type: (value: T) => void;
  // Ends the wait still running: whoever closes the field asks nothing more.
  stop: () => void;
}

export function settler<T>(initial: T, delayMs: number, settle: (value: T) => void): Settler<T> {
  let settled = initial;
  let waiting: { value: T; timer: ReturnType<typeof setTimeout> } | null = null;
  const stop = () => {
    if (waiting !== null) {
      clearTimeout(waiting.timer);
      waiting = null;
    }
  };
  return {
    type: (value) => {
      // The same value again (a render without a keystroke) does not start the wait over.
      if (waiting !== null && Object.is(waiting.value, value)) {
        return;
      }
      stop();
      if (Object.is(value, settled)) {
        return;
      }
      waiting = {
        value,
        timer: setTimeout(() => {
          waiting = null;
          settled = value;
          settle(value);
        }, delayMs),
      };
    },
    stop,
  };
}
