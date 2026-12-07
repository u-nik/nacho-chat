import { defineAppHotkeys } from "@tanstack/react-hotkeys";

// The groups in which the shortcuts dialog shows the keyboard shortcuts, in this order.
export const HOTKEY_GROUPS = ["navigation", "help"] as const;
export type HotkeyGroup = (typeof HOTKEY_GROUPS)[number];

// Every keyboard shortcut of the application with its default; name and group are in the texts (`hotkeys.names`). The
// ID is also the key under which a custom binding is stored on the device: renaming it discards that binding. Shortcuts
// with Alt also work in the composer; otherwise they would never be reachable while writing.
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
