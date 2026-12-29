import { Menu } from "lucide-react";
import { use } from "react";
import { Button } from "@/components/ui/button";
import { showOverlay } from "@/lib/overlays";
import { useMessages } from "@/messages";
import { NavigationContext } from "./navigation";
import { useWaiting } from "./use-waiting";

// Opens the navigation drawer, at the start of a view's header; only in a narrow window, where the drawer exists. The
// rail's counters are in the drawer: a dot on the button says that something waits there, its label what.
export function DrawerButton() {
  if (!use(NavigationContext)) {
    return null;
  }
  return <OpenDrawer />;
}

function OpenDrawer() {
  const texts = useMessages().shell;
  const waiting = useWaiting();
  const counts = waiting.map(({ kind, count }) => texts.waiting[kind]({ count }));
  const label = [texts.navigationLabel, ...counts].join(", ");
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      className="relative -ml-2 shrink-0 text-muted hover:text-foreground"
      onClick={() => showOverlay("navigation")}
      data-drawer-button=""
      data-testid="navigation-open"
      data-waiting={waiting.length > 0}
    >
      <Menu aria-hidden="true" />
      {waiting.length > 0 && (
        <span
          aria-hidden="true"
          className="absolute top-2 right-2 size-2 rounded-full bg-accent ring-2 ring-background"
          data-testid="navigation-waiting"
        />
      )}
    </Button>
  );
}
