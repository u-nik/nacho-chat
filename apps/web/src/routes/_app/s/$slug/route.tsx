import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { DeletedSpace } from "@/components/space/deleted-space";
import { SpaceNotFound } from "@/components/space/space-not-found";
import { SpaceSidebar } from "@/components/space/space-sidebar";
import { useActiveSpace } from "@/components/space/use-active-space";
import { spaceQueries } from "@/lib/queries/spaces";
import { writeAccountValue } from "@/lib/storage";

// Rahmen aller Ansichten eines Space: seine Seitenleiste und daneben der Inhalt.
export const Route = createFileRoute("/_app/s/$slug")({
  loader: ({ context }) => context.queryClient.ensureQueryData(spaceQueries.list()),
  component: SpaceLayout,
});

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
      <Area>
        <SpaceSidebar space={space} />
      </Area>
      <Outlet />
    </Fragment>
  );
}
