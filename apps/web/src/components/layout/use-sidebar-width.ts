import type { RefObject } from "react";
import { type Layout, type LayoutChangedMeta, type PanelImperativeHandle, usePanelRef } from "react-resizable-panels";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { sidebarWidthAsShare, writeSidebarWidth } from "@/lib/sidebar-width";

interface SidebarWidth {
  sidebarRef: RefObject<PanelImperativeHandle | null>;
  contentRef: RefObject<PanelImperativeHandle | null>;
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void;
}

// Remembers the sidebar's width on the device, per account and in pixels (sidebar-width.ts): what the person drags, not
// what a narrower window makes of it. The sidebar's column starts with `readSidebarWidth`; `sidebarRef` and
// `contentRef` belong to the two columns.
export function useSidebarWidth(): SidebarWidth {
  const account = useSignedInAccount();
  const sidebarRef = usePanelRef();
  const contentRef = usePanelRef();
  const onLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    const share = layout["sidebar-column"];
    const sidebar = sidebarRef.current?.getSize();
    const content = contentRef.current?.getSize();
    if (share === undefined || sidebar === undefined || content === undefined) {
      return;
    }
    if (meta.isUserInteraction || sidebarWidthAsShare(account.id)) {
      // After a key on the handle the columns still have their old widths: the layout is new, their sum is the same.
      writeSidebarWidth(account.id, (share / 100) * (sidebar.inPixels + content.inPixels));
    }
  };
  return { sidebarRef, contentRef, onLayoutChanged };
}
