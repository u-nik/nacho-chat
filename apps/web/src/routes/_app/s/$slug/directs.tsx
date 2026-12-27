import { createFileRoute } from "@tanstack/react-router";
import { DirectsPage } from "@/components/directs/directs-page";
import { useSpace } from "@/components/space/use-active-space";
import { directQueries } from "@/lib/queries/directs";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";

// Whatever does not fit there counts as not given: then the view shows everything.
const searchSchema = z.object({
  unread: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/directs")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null) {
      // The list shows its loading and error states itself; the loader only shortens the way to it.
      void context.queryClient.prefetchQuery(directQueries.list(space.id));
    }
  },
  component: Directs,
});

function Directs() {
  const space = useSpace();
  return <DirectsPage key={space.id} space={space} />;
}
