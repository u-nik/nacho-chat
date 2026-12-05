import { useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import type { HotkeyId } from "@/constants/hotkeys";

// Wie ein Tastenkürzel auf diesem Gerät heißt, mit der eigenen Belegung; null: Es ist nicht belegt.
export function useHotkeyLabel(id: HotkeyId): string | null {
  const format = useFormatForDisplay();
  const { hotkey } = useAppHotkeys()[id];
  return hotkey === null ? null : format(hotkey);
}
