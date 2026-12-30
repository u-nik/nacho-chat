import { useRouter, useRouterState } from "@tanstack/react-router";
import { type MouseEvent, useEffect, useRef } from "react";
import { useStore } from "zustand";
import { SpaceRail } from "@/components/space/space-rail";
import { SpaceSidebar } from "@/components/space/space-sidebar";
import { useActiveSpace } from "@/components/space/use-active-space";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { closeOverlay, overlayStore, showOverlay } from "@/lib/overlays";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";
import { Area } from "./area";

function closeOnLink(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest("a[href]") !== null) {
    closeOverlay("navigation");
  }
}

// In a narrow window, the Space rail and the Space's sidebar are one drawer from the left. It closes on choosing a
// conversation or another view, on Escape and on the back gesture (it is a layer).
export function NavigationDrawer() {
  const texts = useMessages().shell;
  const open = useStore(overlayStore, (state) => state.open === "navigation");
  const space = useActiveSpace();
  const usable = space !== null && isInUse(space) ? space : null;
  const router = useRouter();
  // The address the person chose in the drawer: the button that opened it belonged to the view before.
  const handOver = useRef<string | null>(null);

  // Wherever the person went from here, the drawer has done its job; a keyboard shortcut gets there too. The entry that
  // the drawer itself adds to the history keeps the address.
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", (event) => {
        if (event.hrefChanged) {
          handOver.current = overlayStore.getState().open === "navigation" ? event.toLocation.href : null;
          closeOverlay("navigation");
        }
      }),
    [router],
  );
  // Once the chosen view is there, focus that has fallen to the start of the document goes to its drawer button.
  const shownHref = useRouterState({ select: (state) => state.resolvedLocation?.href });
  useEffect(() => {
    if (handOver.current === null || handOver.current !== shownHref) {
      return;
    }
    handOver.current = null;
    if (document.activeElement === null || document.activeElement === document.body) {
      document.querySelector<HTMLElement>("[data-drawer-button]")?.focus();
    }
  }, [shownHref]);

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? showOverlay("navigation") : closeOverlay("navigation"))}>
      <SheetContent
        side="left"
        closeLabel={null}
        aria-describedby={undefined}
        className="nav-scope flex-row"
        // A link to the view already shown leads nowhere: the drawer closes all the same.
        onClick={closeOnLink}
        data-testid="navigation-drawer"
      >
        <SheetTitle className="sr-only">{texts.navigation}</SheetTitle>
        {/* Rail and sidebar lie on the shell, as in the wide layout, which reaches into the device's frame. */}
        <div className="shell flex min-w-0 flex-1 pt-safe pb-safe pl-safe" data-testid="drawer-shell">
          <SpaceRail />
          {usable !== null && (
            <div key={usable.id} className="flex min-w-0 flex-1 flex-col">
              <Area>
                <SpaceSidebar space={usable} />
              </Area>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
