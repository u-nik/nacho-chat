import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadList } from "@/components/thread/thread-list";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { threadQueries } from "@/lib/queries/threads";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/threads")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null) {
      // Die Liste zeigt Lade- und Fehlerzustand selbst; der Loader verkürzt nur den Weg zur ersten Seite.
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
      <ThreadList space={space} />
    </ContentPage>
  );
}
