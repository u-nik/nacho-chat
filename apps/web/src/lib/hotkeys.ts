import { type CustomHotkeys, checkHotkey, type Hotkey } from "@tanstack/react-hotkeys";
import { isHotkeyId } from "@/constants/hotkeys";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage";

// Was am Gerät liegt, hat niemand geprüft: Nur eine Tastenfolge, die die Bibliothek versteht, gilt.
function isHotkey(value: unknown): value is Hotkey {
  if (typeof value === "string") {
    return checkHotkey(value);
  }
  return Array.isArray(value) && value.every((step) => typeof step === "string") && checkHotkey(value);
}

// Die eigenen Belegungen der Tastenkürzel: am Gerät, je Account. Dort steht nur, was von der Vorgabe abweicht (null: ohne Kürzel), damit neue Vorgaben auch die erreichen, die etwas umbelegt haben.
export function readCustomHotkeys(accountId: string): CustomHotkeys {
  const custom: CustomHotkeys = {};
  const stored = readAccountValue(accountId, "hotkeys");
  if (stored === null) {
    return custom;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value === "object" && value !== null) {
      for (const [id, hotkey] of Object.entries(value)) {
        if (isHotkeyId(id) && (hotkey === null || isHotkey(hotkey))) {
          custom[id] = hotkey;
        }
      }
    }
  } catch {
    // Kein JSON: Dann gelten die Vorgaben.
  }
  return custom;
}

export function writeCustomHotkeys(accountId: string, custom: CustomHotkeys): void {
  if (Object.keys(custom).length === 0) {
    removeAccountValue(accountId, "hotkeys");
  } else {
    writeAccountValue(accountId, "hotkeys", JSON.stringify(custom));
  }
}
