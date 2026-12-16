import type { RefObject } from "react";
import { type LayoutChangedMeta, type PanelImperativeHandle, usePanelRef } from "react-resizable-panels";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { sidebarWidthAsShare, writeSidebarWidth } from "@/lib/sidebar-width";

interface SidebarWidth {
  sidebarRef: RefObject<PanelImperativeHandle | null>;
  onLayoutChanged: (layout: unknown, meta: LayoutChangedMeta) => void;
}

// Remembers the sidebar's width on the device, per account and in pixels (sidebar-width.ts): what the person drags, not
// what a narrower window makes of it. The sidebar's column starts with `readSidebarWidth`.
export function useSidebarWidth(): SidebarWidth {
  const account = useSignedInAccount();
  const sidebarRef = usePanelRef();
  const onLayoutChanged = (_layout: unknown, meta: LayoutChangedMeta) => {
    const size = sidebarRef.current?.getSize();
    if (size !== undefined && (meta.isUserInteraction || sidebarWidthAsShare(account.id))) {
      writeSidebarWidth(account.id, size.inPixels);
    }
  };
  return { sidebarRef, onLayoutChanged };
}
