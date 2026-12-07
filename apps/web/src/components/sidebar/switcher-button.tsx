import { Search } from "lucide-react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { showOverlay } from "@/lib/overlays";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { SIDEBAR_LINK } from "./sidebar-link";

// The way to the quick switcher for everyone who does not know its keyboard shortcut; the shortcut is shown next to it.
export function SwitcherButton() {
  const texts = useMessages().switcher;
  const keys = useHotkeyLabel("switcher.open");
  return (
    <button
      type="button"
      className={cn(SIDEBAR_LINK, "w-full shrink-0 border border-border")}
      onClick={() => showOverlay("switcher")}
      data-testid="switcher-open"
    >
      <Search aria-hidden="true" />
      <span className="truncate">{texts.open}</span>
      {keys !== null && (
        <kbd className="ml-auto hidden font-mono text-code text-muted md:inline" data-testid="switcher-keys">
          {keys}
        </kbd>
      )}
    </button>
  );
}
