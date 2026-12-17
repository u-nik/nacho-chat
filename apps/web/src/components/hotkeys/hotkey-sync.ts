import { createContext, useContext } from "react";

// "Use my shortcuts on all my devices" for the shortcuts dialog. AccountHotkeys holds it.
export interface HotkeySync {
  // This device takes its bindings from the account and keeps them there.
  on: boolean;
  // Turning it on, or saving a binding with the account, is under way: until then nothing else changes.
  pending: boolean;
  // The account's bindings are not here (not loaded yet, or loading them failed): until then they cannot be changed.
  waiting: boolean;
  // Why loading the account's bindings failed while they are not here; null: nothing failed.
  loadError: unknown;
  reload: () => void;
  // Fails with the reason if turning it on fails; the caller shows it.
  turn: (on: boolean) => Promise<void>;
}

export const HotkeySyncContext = createContext<HotkeySync | null>(null);

export function useHotkeySync(): HotkeySync {
  const sync = useContext(HotkeySyncContext);
  if (sync === null) {
    throw new Error("useHotkeySync outside AccountHotkeys");
  }
  return sync;
}
