import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useMemo } from "react";
import { declaredFor } from "@/lib/hotkeys";
import { HotkeySyncContext } from "./hotkey-sync";
import { useAccountHotkeys } from "./use-account-hotkeys";

// Whatever a library such as Radix has already handled and suppressed (arrow keys in a menu, Enter in a list) no longer
// triggers a keyboard shortcut.
const DEFAULTS = { hotkey: { ignoreDefaultPrevented: true } };

// The application's keyboard shortcuts with the signed-in person's own bindings (useAccountHotkeys).
export function AccountHotkeys({ children }: { children: ReactNode }) {
  const { custom, change, sync } = useAccountHotkeys();
  const declarations = useMemo(() => declaredFor(custom), [custom]);
  return (
    <HotkeysProvider
      appHotkeys={declarations}
      customHotkeys={custom}
      onCustomHotkeysChange={change}
      defaultOptions={DEFAULTS}
    >
      <HotkeySyncContext value={sync}>{children}</HotkeySyncContext>
    </HotkeysProvider>
  );
}
