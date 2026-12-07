import { useHotkey } from "@tanstack/react-hotkeys";
import { useStore } from "zustand";
import { QuickSwitcher } from "@/components/switcher/quick-switcher";
import { HOTKEYS } from "@/constants/hotkeys";
import { closeOverlay, type Overlay, overlayStore, showOverlay } from "@/lib/overlays";
import { ShortcutsDialog } from "./shortcuts-dialog";

// What can be opened from anywhere: the quick switcher and the shortcuts dialog, with their keyboard shortcuts. Placed
// once in the app shell.
export function AppOverlays() {
  const open = useStore(overlayStore, (state) => state.open);
  useHotkey(HOTKEYS["switcher.open"], () => showOverlay("switcher"));
  useHotkey(HOTKEYS["shortcuts.show"], () => showOverlay("shortcuts"));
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
    </>
  );
}
