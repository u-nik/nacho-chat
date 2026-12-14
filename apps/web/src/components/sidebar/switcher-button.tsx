import { Search } from "lucide-react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { showOverlay } from "@/lib/overlays";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { SIDEBAR_LINK } from "./sidebar-link";

// A Mac's symbols stand together in the field, "⌘K": the label puts a space after each modifier.
const AFTER_MODIFIER = /(?<=[⌘⌥⇧⌃]) /gu;

// The way to the quick switcher for everyone who does not know its keyboard shortcut; the shortcut is shown next to it.
export function SwitcherButton() {
  const texts = useMessages().switcher;
  const keys = useHotkeyLabel("switcher.open");
  return (
    <button
      type="button"
      // Positioned, it lies over the end of the status's area for a finger above it (`touch-target-down`) and keeps its
      // own taps.
      className={cn(
        SIDEBAR_LINK,
        "relative mb-2 w-full shrink-0 border border-border bg-surface-glass hover:bg-surface",
      )}
      onClick={() => showOverlay("switcher")}
      data-testid="switcher-open"
    >
      <Search aria-hidden="true" />
      <span className="truncate">{texts.open}</span>
      {keys !== null && (
        <kbd
          className="ml-auto hidden rounded-control border border-border px-1 text-caption text-muted md:inline"
          data-testid="switcher-keys"
        >
          {keys.replace(AFTER_MODIFIER, "")}
        </kbd>
      )}
    </button>
  );
}
