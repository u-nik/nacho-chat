import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { ScheduledList } from "@/components/scheduled/scheduled-list";
import { useSpace } from "@/components/space/use-active-space";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/scheduled")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null) {
      // The list shows its loading and error states itself; the loader only shortens the way to it.
      await context.queryClient.prefetchQuery(scheduledQueries.list(space.id));
    }
  },
  component: Scheduled,
});

function Scheduled() {
  const texts = useMessages().scheduled;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="scheduled" context={space.name}>
      {/* Rows disappear when their message goes out or is deleted: focus stays in the list. */}
      <FocusKeeper testId="scheduled-region">
        <ScheduledList space={space} />
      </FocusKeeper>
    </ContentPage>
  );
}
