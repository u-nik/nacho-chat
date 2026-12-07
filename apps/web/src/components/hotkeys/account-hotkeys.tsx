import { type CustomHotkeys, HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { HOTKEYS } from "@/constants/hotkeys";
import { readCustomHotkeys, writeCustomHotkeys } from "@/lib/hotkeys";

// Whatever a library such as Radix has already handled and suppressed (arrow keys in a menu, Enter in a list) no longer
// triggers a keyboard shortcut.
const DEFAULTS = { hotkey: { ignoreDefaultPrevented: true } };

// The application's keyboard shortcuts with the signed-in person's own bindings; those are stored on the device.
export function AccountHotkeys({ children }: { children: ReactNode }) {
  const account = useSignedInAccount();
  const [custom, setCustom] = useState<CustomHotkeys>(() => readCustomHotkeys(account.id));
  return (
    <HotkeysProvider
      appHotkeys={HOTKEYS}
      customHotkeys={custom}
      onCustomHotkeysChange={(next) => {
        setCustom(next);
        writeCustomHotkeys(account.id, next);
      }}
      defaultOptions={DEFAULTS}
    >
      {children}
    </HotkeysProvider>
  );
}
