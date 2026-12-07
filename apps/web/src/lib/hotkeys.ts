import { type CustomHotkeys, checkHotkey, type Hotkey } from "@tanstack/react-hotkeys";
import { isHotkeyId } from "@/constants/hotkeys";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage";

// Nobody has checked what is stored on the device: only a key sequence that the library understands counts.
function isHotkey(value: unknown): value is Hotkey {
  if (typeof value === "string") {
    return checkHotkey(value);
  }
  return Array.isArray(value) && value.every((step) => typeof step === "string") && checkHotkey(value);
}

// The custom bindings of the keyboard shortcuts: on the device, per account. Only what differs from the default is
// stored there (null: without a shortcut), so that new defaults also reach those who have rebound something.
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
    // Not JSON: then the defaults apply.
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
