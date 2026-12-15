import { createFileRoute } from "@tanstack/react-router";
import { GroupList } from "@/components/groups/group-list";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { seesWholeSpace } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/groups")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    // A guest sees no group (3.3): there is nothing to load for them.
    if (space !== null && space.deletion == null && seesWholeSpace(space.membership.role)) {
      // The list shows its loading and error states itself; the loader only shortens the way to it.
      await context.queryClient.prefetchQuery(groupQueries.list(space.id));
    }
  },
  component: Groups,
});

function Groups() {
  const messages = useMessages();
  const space = useSpace();
  return (
    <ContentPage
      title={messages.groups.title}
      description={messages.groups.description}
      testId="groups"
      context={space.name}
    >
      {seesWholeSpace(space.membership.role) ? (
        <FocusKeeper testId="groups-region">
          <GroupList space={space} />
        </FocusKeeper>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.groups}
        </Notice>
      )}
    </ContentPage>
  );
}
