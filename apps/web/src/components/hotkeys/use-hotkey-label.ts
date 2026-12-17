import { type Hotkey, useAppHotkeys, useFormatForDisplay } from "@tanstack/react-hotkeys";
import type { HotkeyId } from "@/constants/hotkeys";
import { useMessages } from "@/messages";

// How a binding is written on this device: the two steps of a sequence with a word between them ("G then T").
// `spoken` names the keys in words instead of the symbols of a keyboard, for a text that is read out.
export function useHotkeyFormat(): (hotkey: Hotkey, spoken?: boolean) => string {
  const format = useFormatForDisplay();
  const between = useMessages().hotkeys.sequenceStep;
  return (hotkey, spoken = false) => format(hotkey, { useSymbols: !spoken, sequenceSeparator: ` ${between} ` });
}

// What a keyboard shortcut is called on this device, with the person's own binding; null: it is not bound.
export function useHotkeyLabel(id: HotkeyId, spoken = false): string | null {
  const format = useHotkeyFormat();
  const { hotkey } = useAppHotkeys()[id];
  return hotkey === null ? null : format(hotkey, spoken);
}
