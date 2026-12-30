import { createFileRoute } from "@tanstack/react-router";
import { GroupList } from "@/components/groups/group-list";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { seesWholeSpace } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/groups")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    // A guest sees no group (3.3): there is nothing to load for them.
    if (space !== null && isInUse(space) && seesWholeSpace(space.membership.role)) {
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
      {/* Focus stays in the page when the role changes under it and the list gives way to the notice. */}
      <FocusKeeper testId="groups-region">
        {seesWholeSpace(space.membership.role) ? (
          <GroupList space={space} />
        ) : (
          <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
            {messages.noAccess.groups}
          </Notice>
        )}
      </FocusKeeper>
    </ContentPage>
  );
}
