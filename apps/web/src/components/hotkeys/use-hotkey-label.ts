import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import type { HotkeyId } from "@/constants/hotkeys";

// What a keyboard shortcut is called on this device, with the person's own binding; null: it is not bound.
export function useHotkeyLabel(id: HotkeyId): string | null {
  const format = useFormatForDisplay();
  const { hotkey } = useAppHotkeys()[id];
  return hotkey === null ? null : format(hotkey);
}
