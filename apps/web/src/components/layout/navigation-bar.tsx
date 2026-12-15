import { use } from "react";
import { DrawerButton } from "./drawer-button";
import { NavigationContext } from "./navigation";

// The way into the navigation drawer for a view without a header of its own: while a conversation is loading or has
// failed, and on the pages in the middle of the window.
export function NavigationBar() {
  if (!use(NavigationContext)) {
    return null;
  }
  return (
    <div className="flex min-h-16 shrink-0 items-center border-b border-border px-4" data-testid="navigation-bar">
      <DrawerButton />
    </div>
  );
}
