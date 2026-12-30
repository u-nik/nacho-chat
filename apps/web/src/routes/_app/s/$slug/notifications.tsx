import { createFileRoute } from "@tanstack/react-router";
import { KeywordSettings } from "@/components/keywords/keyword-settings";
import { ContentPage } from "@/components/layout/content-page";
import { useSpace } from "@/components/space/use-active-space";
import { keywordQueries } from "@/lib/queries/keywords";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/notifications")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The form shows its loading and error states itself; the loader only shortens the way to it.
      await context.queryClient.prefetchQuery(keywordQueries.list(space.id));
    }
  },
  component: Notifications,
});

// What the person wants to hear of in the Space. How much of a conversation, they choose at the conversation itself, and
// on which ways, in their profile.
function Notifications() {
  const texts = useMessages().keywords;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="notifications" context={space.name}>
      <KeywordSettings key={space.id} space={space} />
    </ContentPage>
  );
}
