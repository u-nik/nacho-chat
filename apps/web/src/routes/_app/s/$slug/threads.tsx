import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadList } from "@/components/thread/thread-list";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { threadQueries } from "@/lib/queries/threads";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/threads")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The list shows its loading and error states itself; the loader only shortens the way to the first page.
      await context.queryClient.prefetchInfiniteQuery(threadQueries.list(space.id));
    }
  },
  component: Threads,
});

function Threads() {
  const texts = useMessages().threads;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="threads" context={space.name}>
      <FocusKeeper testId="threads-region">
        <ThreadList space={space} />
      </FocusKeeper>
    </ContentPage>
  );
}
