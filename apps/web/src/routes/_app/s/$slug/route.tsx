import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { usePanelLayout } from "@/components/layout/use-panel-layout";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { DeletedSpace } from "@/components/space/deleted-space";
import { SpaceNotFound } from "@/components/space/space-not-found";
import { SpaceSidebar } from "@/components/space/space-sidebar";
import { useActiveSpace } from "@/components/space/use-active-space";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { spaceQueries } from "@/lib/queries/spaces";
import { writeAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Rahmen aller Ansichten eines Space: seine Seitenleiste und daneben der Inhalt.
export const Route = createFileRoute("/_app/s/$slug")({
  loader: ({ context }) => context.queryClient.ensureQueryData(spaceQueries.list()),
  component: SpaceLayout,
});

// Die Bibliothek setzt die Kennung einer Spalte auch als `data-testid`: Sie darf keiner eigenen gleichen.
const COLUMNS = ["sidebar-column", "content-column"];

// Seitenleiste und Inhalt nebeneinander, mit verstellbarer Breite; in einem schmalen Fenster steht die Seitenleiste über dem Inhalt.
function SpaceColumns({ space }: { space: Space }) {
  const messages = useMessages();
  const wide = useWideLayout();
  const layout = usePanelLayout("space", COLUMNS);
  const sidebar = (
    <Area>
      <SpaceSidebar space={space} />
    </Area>
  );
  if (!wide) {
    return (
      <>
        {sidebar}
        <Outlet />
      </>
    );
  }
  return (
    <ResizablePanelGroup
      id="space-columns"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel
        id="sidebar-column"
        defaultSize={256}
        minSize={208}
        maxSize={416}
        groupResizeBehavior="preserve-pixel-size"
        className="flex min-w-0 flex-col"
        style={{ overflow: "hidden" }}
      >
        {sidebar}
      </ResizablePanel>
      <ResizableHandle aria-label={messages.sidebar.resize} data-testid="sidebar-resize" />
      <ResizablePanel id="content-column" minSize="40%" className="flex min-w-0" style={{ overflow: "hidden" }}>
        <Outlet />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function SpaceLayout() {
  const account = useSignedInAccount();
  const space = useActiveSpace();
  const navigating = useRouterState({ select: (state) => state.isLoading });
  const usableSpaceId = space !== null && space.deletion == null ? space.id : null;

  const slug = space?.slug;

  // Die Startseite führt beim nächsten Besuch wieder hierher, und der Start kennt dann die Kennung zum Kurznamen der Adresse.
  useEffect(() => {
    if (usableSpaceId !== null && slug !== undefined) {
      writeAccountValue(account.id, "last-space", usableSpaceId);
      writeAccountValue(account.id, `space-id:${slug}`, usableSpaceId);
    }
  }, [account.id, usableSpaceId, slug]);

  if (space === null) {
    // Wer den Space eben verlassen hat, ist schon unterwegs zur Startseite und soll kein „nicht gefunden“ aufblitzen sehen.
    return navigating ? null : <SpaceNotFound />;
  }
  if (space.deletion != null) {
    // Der Schlüssel trennt die gelöschten Spaces: Der Fehler eines Versuchs gehört nicht zum nächsten.
    return <DeletedSpace key={space.id} space={space} deletion={space.deletion} />;
  }
  // Der Schlüssel setzt beim Wechsel des Space zurück, was die Ansicht hält: Eingaben, offene Dialoge, einen eben erzeugten Link.
  return (
    <Fragment key={space.id}>
      <SpaceColumns space={space} />
    </Fragment>
  );
}
