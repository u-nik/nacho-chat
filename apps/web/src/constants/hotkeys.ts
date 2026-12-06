import { defineAppHotkeys } from "@tanstack/react-hotkeys";

// Die Gruppen, in denen der Kürzel-Dialog die Tastenkürzel zeigt, in dieser Reihenfolge.
export const HOTKEY_GROUPS = ["navigation", "help"] as const;
export type HotkeyGroup = (typeof HOTKEY_GROUPS)[number];

// Jedes Tastenkürzel der Anwendung mit seiner Vorgabe; Name und Gruppe stehen in den Texten (`hotkeys.names`). Die Kennung ist auch der Schlüssel, unter dem eine eigene Belegung am Gerät liegt: Wer sie umbenennt, verwirft diese. Kürzel mit Alt gelten auch im Eingabefeld, sonst wären sie beim Schreiben nie erreichbar.
export const HOTKEYS = defineAppHotkeys({
  "switcher.open": { hotkey: "Mod+K", meta: { group: "navigation" } },
  "conversation.previous": {
    hotkey: "Alt+ArrowUp",
    meta: { group: "navigation" },
    options: { ignoreInputs: false },
  },
  "conversation.next": {
    hotkey: "Alt+ArrowDown",
    meta: { group: "navigation" },
    options: { ignoreInputs: false },
  },
  "conversation.previousUnread": {
    hotkey: "Alt+Shift+ArrowUp",
    meta: { group: "navigation" },
    options: { ignoreInputs: false },
  },
  "conversation.nextUnread": {
    hotkey: "Alt+Shift+ArrowDown",
    meta: { group: "navigation" },
    options: { ignoreInputs: false },
  },
  "threads.open": { hotkey: "Mod+Shift+Y", meta: { group: "navigation" } },
  "search.open": { hotkey: "Mod+Shift+F", meta: { group: "navigation" } },
  "shortcuts.show": { hotkey: "Mod+/", meta: { group: "help" } },
});

export type HotkeyId = keyof typeof HOTKEYS;

export function isHotkeyId(id: string): id is HotkeyId {
  return Object.hasOwn(HOTKEYS, id);
}

declare module "@tanstack/react-hotkeys" {
  interface Register {
    appHotkeys: typeof HOTKEYS;
  }
}
