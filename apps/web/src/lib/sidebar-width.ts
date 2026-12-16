import { readAccountValue, removeAccountValue, storedLayout, writeAccountValue } from "./storage.ts";

// The sidebar's width in pixels: 256 at first, to be dragged between 208 and 416. It stays the same in a window of any
// width; the column next to it takes the rest.
export const SIDEBAR_WIDTH = { initial: 256, min: 208, max: 416 } as const;

// Before v0.49 the width was remembered as a share of the area, under the key the panel library builds from the group's
// ID and its columns, joined by colons (usePanelLayout).
const SHARE_KEY = "panels:react-resizable-panels:space:sidebar-column:content-column";

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));
}

// The width the sidebar starts with, out of what the device holds; nobody has checked that. A share from before applies
// once more as such (`"20%"`), until the width it gives is remembered in pixels.
export function sidebarWidth(stored: string | null, share: string | null): number | `${number}%` {
  const width = stored === null ? Number.NaN : Number.parseFloat(stored);
  if (Number.isFinite(width)) {
    return clampSidebarWidth(width);
  }
  const layout = storedLayout(share);
  const percent: unknown = layout === null ? undefined : JSON.parse(layout)["sidebar-column"];
  if (typeof percent === "number" && percent > 0 && percent < 100) {
    return `${percent}%`;
  }
  return SIDEBAR_WIDTH.initial;
}

export function readSidebarWidth(accountId: string): number | `${number}%` {
  return sidebarWidth(readAccountValue(accountId, "sidebar-width"), readAccountValue(accountId, SHARE_KEY));
}

// Whether the width is still remembered only as a share: then the first layout writes it in pixels.
export function sidebarWidthAsShare(accountId: string): boolean {
  return readAccountValue(accountId, SHARE_KEY) !== null;
}

// The share goes only once the width in pixels is kept: a full storage would otherwise lose both.
export function writeSidebarWidth(accountId: string, width: number): void {
  const value = String(clampSidebarWidth(width));
  writeAccountValue(accountId, "sidebar-width", value);
  if (readAccountValue(accountId, "sidebar-width") === value) {
    removeAccountValue(accountId, SHARE_KEY);
  }
}
