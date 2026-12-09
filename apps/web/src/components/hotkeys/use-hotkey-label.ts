import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import type { HotkeyId } from "@/constants/hotkeys";

// What a keyboard shortcut is called on this device, with the person's own binding; null: it is not bound. `spoken`
// names the keys in words instead of the symbols of a keyboard, for a text that is read out.
export function useHotkeyLabel(id: HotkeyId, spoken = false): string | null {
  const format = useFormatForDisplay();
  const { hotkey } = useAppHotkeys()[id];
  return hotkey === null ? null : format(hotkey, { useSymbols: !spoken });
}
