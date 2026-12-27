import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { useStore } from "zustand";
import { PauseDialog } from "@/components/account/pause-dialog";
import { CreateSpaceDialog } from "@/components/space/create-space-dialog";
import { CustomStatusDialog } from "@/components/space/custom-status-dialog";
import { QuickSwitcher } from "@/components/switcher/quick-switcher";
import { HOTKEYS } from "@/constants/hotkeys";
import { onDesktopRequest } from "@/lib/desktop";
import { topLayer } from "@/lib/layers";
import { closeOverlay, type Overlay, overlayStore, showOverlay } from "@/lib/overlays";
import { ShortcutsDialog } from "./shortcuts-dialog";

// Focus target when a dialog opened from the rail closes after its button is gone (drawer closed, right to create lost).
const nearRail = () =>
  document.querySelector<HTMLElement>("[data-space-rail]") ??
  document.querySelector<HTMLElement>("[data-drawer-button]");

// The shell's dialogs from lib/overlays.ts (the drawer has its own place) and their shortcuts. Placed once. The desktop
// app's menu opens two of them as well (src/lib/desktop-protocol.ts), only while no dialog, sheet or drawer is open
// (src/lib/layers.ts).
export function AppOverlays() {
  const open = useStore(overlayStore, (state) => state.open);
  useHotkey(HOTKEYS["switcher.open"], () => showOverlay("switcher"));
  useHotkey(HOTKEYS["shortcuts.show"], () => showOverlay("shortcuts"));
  useEffect(
    () =>
      onDesktopRequest((request) => {
        if (request.type === "command" && topLayer() === null) {
          showOverlay(request.command);
        }
      }),
    [],
  );
  const toggle = (overlay: Overlay) => (next: boolean) => {
    if (next) {
      showOverlay(overlay);
    } else {
      closeOverlay(overlay);
    }
  };
  return (
    <>
      <QuickSwitcher open={open === "switcher"} onOpenChange={toggle("switcher")} />
      <ShortcutsDialog open={open === "shortcuts"} onOpenChange={toggle("shortcuts")} />
      <CreateSpaceDialog
        open={open === "create-space"}
        onOpenChange={toggle("create-space")}
        fallbackFocus={nearRail}
      />
      <CustomStatusDialog open={open === "status"} onOpenChange={toggle("status")} fallbackFocus={nearRail} />
      <PauseDialog open={open === "pause"} onOpenChange={toggle("pause")} fallbackFocus={nearRail} />
    </>
  );
}
