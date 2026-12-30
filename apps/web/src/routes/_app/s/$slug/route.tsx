import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, type RefObject, useEffect, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { useStore } from "zustand";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { CallRinging } from "@/components/call/call-ringing";
import { DirectsColumn } from "@/components/directs/directs-column";
import { useDirectsView } from "@/components/directs/use-directs-view";
import { useKeepDrafts } from "@/components/drafts/use-draft-sync";
import { Area } from "@/components/layout/area";
import { NO_PANEL_FRAME, PANEL_FRAME } from "@/components/layout/frame";
import { useSidebarWidth } from "@/components/layout/use-sidebar-width";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { useConversationHotkeys } from "@/components/sidebar/use-conversation-hotkeys";
import { DeletedSpace } from "@/components/space/deleted-space";
import { SpaceNotFound } from "@/components/space/space-not-found";
import { SpaceSidebar } from "@/components/space/space-sidebar";
import { SuspendedSpace } from "@/components/space/suspended-space";
import { useActiveSpace } from "@/components/space/use-active-space";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { callsHere } from "@/lib/calls-here";
import { channelGroupQueries } from "@/lib/queries/channel-groups";
import { keywordQueries } from "@/lib/queries/keywords";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { readSidebarWidth, SIDEBAR_WIDTH } from "@/lib/sidebar-width";
import { isInUse } from "@/lib/spaces";
import { heldNavigations } from "@/lib/step-back";
import { writeAccountValue } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Frame of all views of a Space: its sidebar and the content next to it.
export const Route = createFileRoute("/_app/s/$slug")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The sidebar waits for the person's channel groups along with the channels: they load with the view, not after
      // it. Not awaited: the sidebar shows their loading and error states itself.
      void context.queryClient.prefetchQuery(channelGroupQueries.list(space.id, space.membership.memberId));
      // Neither does a history wait for the person's keywords: it marks them once they are there.
      void context.queryClient.prefetchQuery(keywordQueries.list(space.id));
    }
  },
  component: SpaceLayout,
});

interface SidebarColumnProps {
  space: Space;
  sidebarRef: RefObject<PanelImperativeHandle | null>;
}

// The sidebar's column with the width remembered on the device; it reads the width again whenever it appears. While the
// address names the list of all direct messages, that stands in the sidebar's place (specification 3.16). The library
// also sets a column's ID as `data-testid`: it must not equal one of the app's own.
function SidebarColumn({ space, sidebarRef }: SidebarColumnProps) {
  const account = useSignedInAccount();
  const [width] = useState(() => readSidebarWidth(account.id));
  const { view, setView } = useDirectsView();
  return (
    <ResizablePanel
      id="sidebar-column"
      panelRef={sidebarRef}
      defaultSize={width}
      minSize={SIDEBAR_WIDTH.min}
      maxSize={SIDEBAR_WIDTH.max}
      groupResizeBehavior="preserve-pixel-size"
      // On the shell, also for what shows in place of the sidebar when it fails.
      className="nav-scope flex min-w-0 flex-col"
      style={{ overflow: "hidden" }}
    >
      <Area>
        {view === null ? <SpaceSidebar space={space} /> : <DirectsColumn space={space} view={view} onView={setView} />}
      </Area>
    </ResizablePanel>
  );
}

// Sidebar and content side by side, with adjustable width. In a narrow window the sidebar is in the navigation drawer
// (app shell), and the content has the width to itself; it stays the same element in the tree either way.
function SpaceColumns({ space }: { space: Space }) {
  const messages = useMessages();
  const wide = useWideLayout();
  const { sidebarRef, contentRef, onLayoutChanged } = useSidebarWidth();
  useConversationHotkeys(space);
  useKeepDrafts(space.id);
  return (
    // The sidebar lies on the shell up to the window's edge.
    <div className={cn("flex min-h-0 min-w-0 flex-1", wide && NO_PANEL_FRAME)}>
      {/* Only where the page offers calls: the desktop app does not ring with a way in it cannot take. */}
      {callsHere && <CallRinging space={space} />}
      <ResizablePanelGroup id="space-columns" onLayoutChanged={onLayoutChanged}>
        {wide && <SidebarColumn space={space} sidebarRef={sidebarRef} />}
        {wide && <ResizableHandle aria-label={messages.sidebar.resize} data-testid="sidebar-resize" />}
        {/* A panel clips its own content; the column leaves its shadow visible. */}
        <ResizablePanel
          id="content-column"
          panelRef={contentRef}
          minSize="40%"
          className={cn("flex min-w-0", wide && PANEL_FRAME)}
          style={{ overflow: wide ? "visible" : "hidden" }}
        >
          <Outlet />
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

function SpaceLayout() {
  const account = useSignedInAccount();
  const space = useActiveSpace();
  // On the way to another address; a layer's entry in the history (same address) loads too, but leads nowhere.
  const loading = useRouterState({
    select: (state) => state.isLoading && state.location.href !== state.resolvedLocation?.href,
  });
  const held = useStore(heldNavigations, (state) => state.waiting.length > 0);
  const usableSpaceId = space !== null && isInUse(space) ? space.id : null;

  const slug = space?.slug;

  // On the next visit the start page leads here again, and the startup then knows the ID for the URL's slug.
  useEffect(() => {
    if (usableSpaceId !== null && slug !== undefined) {
      writeAccountValue(account.id, "last-space", usableSpaceId);
      writeAccountValue(account.id, `space-id:${slug}`, usableSpaceId);
    }
  }, [account.id, usableSpaceId, slug]);

  if (space === null) {
    // Whoever has just left the Space is already on the way to the start page and should not see a "not found" flash
    // up.
    return loading || held ? null : <SpaceNotFound />;
  }
  if (space.deletion != null) {
    // The key separates the deleted Spaces: the error of one attempt does not belong to the next.
    return <DeletedSpace key={space.id} space={space} deletion={space.deletion} />;
  }
  if (space.suspension != null) {
    return <SuspendedSpace key={space.id} space={space} suspension={space.suspension} />;
  }
  // On a change of Space the key resets what the view holds: input, open dialogs, a link just created.
  return (
    <Fragment key={space.id}>
      <SpaceColumns space={space} />
    </Fragment>
  );
}
