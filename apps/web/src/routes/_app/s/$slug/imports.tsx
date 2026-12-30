import { createFileRoute } from "@tanstack/react-router";
import { SpaceImports } from "@/components/imports/space-imports";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { canImportWorkspace } from "@/lib/permissions";
import { importQueries } from "@/lib/queries/imports";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/imports")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && canImportWorkspace(space.membership.role)) {
      await context.queryClient.prefetchInfiniteQuery(importQueries.list(space.id));
    }
  },
  component: Imports,
});

// Importing a Slack workspace (3.34), for owners. The settings of the Space and the email at the end lead here.
function Imports() {
  const messages = useMessages();
  const texts = messages.imports;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="imports" context={space.name}>
      {canImportWorkspace(space.membership.role) ? (
        <FocusKeeper testId="imports-region">
          <SpaceImports key={space.id} space={space} />
        </FocusKeeper>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.imports}
        </Notice>
      )}
    </ContentPage>
  );
}
