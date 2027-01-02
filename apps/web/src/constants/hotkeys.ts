import { defineAppHotkeys } from "@tanstack/react-hotkeys";

// The groups in which the shortcuts dialog shows the keyboard shortcuts, in this order.
export const HOTKEY_GROUPS = ["navigation", "writing", "formatting", "emoji", "calls", "help"] as const;
export type HotkeyGroup = (typeof HOTKEY_GROUPS)[number];

// Every keyboard shortcut of the application with its default; name and group are in the texts (`hotkeys.names`). The
// ID is also the key under which a custom binding is stored on the device: renaming it discards that binding. The
// shortcuts of the page with Alt also work in the composer; otherwise they would never be reachable while writing.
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
  // Asks first, like the entry in the Space menu.
  "space.markRead": { hotkey: "Mod+Alt+Shift+R", meta: { group: "navigation" } },
  "threads.open": { hotkey: "Mod+Shift+Y", meta: { group: "navigation" } },
  // Not Mod+Shift+K as in Slack: Firefox opens its web console with that on Windows and Linux.
  "directs.open": { hotkey: "Mod+Shift+D", meta: { group: "navigation" } },
  "search.open": { hotkey: "Mod+Shift+F", meta: { group: "navigation" } },
  // In the emoji picker, for the emoji that has focus: what a right click offers with a mouse. Not in its search field.
  "emoji.skinTones": { hotkey: "Alt+Enter", meta: { group: "emoji" } },
  // Not Mod+Shift+P: Firefox keeps that for a private window.
  "pins.toggle": { hotkey: "Mod+Shift+L", meta: { group: "navigation" } },
  // Not Mod+E alone: that is code in the rich-text composer.
  "files.toggle": { hotkey: "Mod+Shift+E", meta: { group: "navigation" } },
  // Only while the person is in a call; also while writing, as with Slack's huddles.
  // Capture: a focused Radix menu button takes Space for itself, even with modifiers.
  "call.microphone": {
    hotkey: "Mod+Shift+Space",
    meta: { group: "calls" },
    options: { ignoreInputs: false, capture: true },
  },
  // At a composer: what holding Send offers, if the message can go out later. Capture: otherwise the field would take the
  // key as a new line first, and an entry of the open menu as a pick.
  "message.sendLater": { hotkey: "Mod+Shift+Enter", meta: { group: "writing" }, options: { capture: true } },
  "shortcuts.show": { hotkey: "Mod+/", meta: { group: "help" } },
  // In the rich-text composer and the edit field alone (specification 3.7); the digits count by their place on the
  // keyboard, whatever Shift makes of them.
  "format.bold": { hotkey: "Mod+B", meta: { group: "formatting" } },
  "format.italic": { hotkey: "Mod+I", meta: { group: "formatting" } },
  "format.strikethrough": { hotkey: "Mod+Shift+X", meta: { group: "formatting" } },
  "format.code": { hotkey: "Mod+E", meta: { group: "formatting" } },
  "format.link": { hotkey: "Mod+Shift+U", meta: { group: "formatting" } },
  "format.numberedList": { hotkey: "Mod+Shift+7", meta: { group: "formatting" } },
  "format.bulletList": { hotkey: "Mod+Shift+8", meta: { group: "formatting" } },
  "format.quote": { hotkey: "Mod+Shift+9", meta: { group: "formatting" } },
  "format.codeBlock": { hotkey: "Mod+Alt+Shift+C", meta: { group: "formatting" } },
  // Not Mod+Alt with a digit: on Windows that is AltGr, which types signs of its own there.
  "format.text": { hotkey: "Mod+Alt+Shift+0", meta: { group: "formatting" } },
  "format.heading1": { hotkey: "Mod+Alt+Shift+1", meta: { group: "formatting" } },
  "format.heading2": { hotkey: "Mod+Alt+Shift+2", meta: { group: "formatting" } },
  "format.heading3": { hotkey: "Mod+Alt+Shift+3", meta: { group: "formatting" } },
  // In a table, it opens the table's menu. No T: with Alt and whatever else, sonner moves the focus to the toasts.
  "format.table": { hotkey: "Mod+Alt+Shift+G", meta: { group: "formatting" } },
  "format.formula": { hotkey: "Mod+Alt+Shift+M", meta: { group: "formatting" } },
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
