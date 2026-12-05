import { type CustomHotkeys, HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { HOTKEYS } from "@/constants/hotkeys";
import { readCustomHotkeys, writeCustomHotkeys } from "@/lib/hotkeys";

// Was eine Bibliothek wie Radix schon behandelt und unterbunden hat (Pfeiltasten in einem Menü, Enter in einer Liste), löst kein Tastenkürzel mehr aus.
const DEFAULTS = { hotkey: { ignoreDefaultPrevented: true } };

// Die Tastenkürzel der Anwendung mit den eigenen Belegungen der angemeldeten Person; die liegen am Gerät.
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
