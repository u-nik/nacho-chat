import {
  type CustomHotkeys,
  checkHotkey,
  type Hotkey,
  type HotkeyPlatform,
  parseHotkey,
} from "@tanstack/react-hotkeys";
import { HOTKEYS, type HotkeyId, isHotkeyId } from "../constants/hotkeys.ts";
import type { ClientSetting } from "../types/index.ts";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage.ts";

// Nobody has checked what is stored: only a key sequence that the library understands counts.
function isHotkey(value: unknown): value is Hotkey {
  if (typeof value === "string") {
    return checkHotkey(value);
  }
  return Array.isArray(value) && value.every((step) => typeof step === "string") && checkHotkey(value);
}

// The custom bindings out of what the device or the account holds: only known shortcuts with a binding the library
// understands (null: without a shortcut). Whatever else is there was written by an older build or by hand.
export function sanitizeHotkeys(value: unknown): CustomHotkeys {
  const custom: CustomHotkeys = {};
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [id, hotkey] of Object.entries(value)) {
      if (isHotkeyId(id) && (hotkey === null || isHotkey(hotkey))) {
        custom[id] = hotkey;
      }
    }
  }
  return custom;
}

// The account's bindings out of its client setting: it keeps some only once a value came back with a version; null: it
// keeps none yet.
export function accountHotkeys(setting: ClientSetting | undefined): CustomHotkeys | null {
  return setting?.etag === undefined ? null : sanitizeHotkeys(setting.value);
}

// The custom bindings of the keyboard shortcuts: on the device, per account. Only what differs from the default is
// stored there, so that new defaults also reach those who have rebound something.
export function readCustomHotkeys(accountId: string): CustomHotkeys {
  const stored = readAccountValue(accountId, "hotkeys");
  if (stored === null) {
    return {};
  }
  try {
    return sanitizeHotkeys(JSON.parse(stored));
  } catch {
    // Not JSON: then the defaults apply.
    return {};
  }
}

export function writeCustomHotkeys(accountId: string, custom: CustomHotkeys): void {
  if (Object.keys(custom).length === 0) {
    removeAccountValue(accountId, "hotkeys");
  } else {
    writeAccountValue(accountId, "hotkeys", JSON.stringify(custom));
  }
}

function sameHotkey(a: Hotkey | null | undefined, b: Hotkey | null | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((step, index) => step === b[index]);
  }
  return a === b;
}

export function sameHotkeys(a: CustomHotkeys, b: CustomHotkeys): boolean {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)].filter(isHotkeyId));
  return [...ids].every((id) => sameHotkey(a[id], b[id]));
}

// Whether this device takes its bindings from the account and keeps them there ("Use my shortcuts on all my devices").
// Each device decides for itself.
export function readHotkeySync(accountId: string): boolean {
  return readAccountValue(accountId, "hotkeys-sync") === "on";
}

export function writeHotkeySync(accountId: string, on: boolean): void {
  if (on) {
    writeAccountValue(accountId, "hotkeys-sync", "on");
  } else {
    removeAccountValue(accountId, "hotkeys-sync");
  }
}

// The key under which the account keeps the bindings: Command and Ctrl do not translate between macOS and the other
// systems, so each has its own.
export function hotkeysSettingKey(platform: HotkeyPlatform): "hotkeys-mac" | "hotkeys-other" {
  return platform === "mac" ? "hotkeys-mac" : "hotkeys-other";
}

// What turning on syncing does with the device's bindings and the account's (null: the account keeps none yet). The
// account's win; they replace bindings of the device's own only once the person has confirmed it.
export type SyncStart =
  | { kind: "upload" }
  | { kind: "adopt"; hotkeys: CustomHotkeys }
  | { kind: "confirm"; hotkeys: CustomHotkeys };

export function syncStart(device: CustomHotkeys, account: CustomHotkeys | null): SyncStart {
  if (account === null) {
    return { kind: "upload" };
  }
  if (Object.keys(device).length === 0 || sameHotkeys(device, account)) {
    return { kind: "adopt", hotkeys: account };
  }
  return { kind: "confirm", hotkeys: account };
}

// Whether a binding works only while no text field has focus: a sequence whose first step has neither Ctrl nor Command
// would fire while writing.
export function onlyOutsideText(hotkey: Hotkey | null, platform: HotkeyPlatform): boolean {
  if (!Array.isArray(hotkey)) {
    return false;
  }
  const [first] = hotkey;
  if (first === undefined) {
    return false;
  }
  const parsed = parseHotkey(first, platform);
  return !parsed.ctrl && !parsed.meta;
}

type Declarations = typeof HOTKEYS;
type Declarable = { -readonly [K in HotkeyId]: Declarations[K] };

function declare<K extends HotkeyId>(declarations: Declarable, id: K, value: Declarations[K]): void {
  declarations[id] = value;
}

// The declarations with the rule for text fields that a person's sequence needs: what a shortcut declares for its
// default (Alt with an arrow also works in the composer) does not hold for a sequence. The library then decides by
// its first step: with Ctrl or Command it fires in text fields, otherwise not (`onlyOutsideText`).
export function declaredFor(custom: CustomHotkeys): Declarations {
  const declarations: Declarable = { ...HOTKEYS };
  for (const id of Object.keys(HOTKEYS).filter(isHotkeyId)) {
    const declared = HOTKEYS[id];
    if (Array.isArray(custom[id]) && declared.options?.ignoreInputs !== undefined) {
      declare(declarations, id, { ...declared, options: { ...declared.options, ignoreInputs: "auto" } });
    }
  }
  return declarations;
}
