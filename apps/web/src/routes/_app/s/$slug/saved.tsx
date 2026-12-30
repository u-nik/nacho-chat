import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { SavedList } from "@/components/saved/saved-list";
import { useSpace } from "@/components/space/use-active-space";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { savedQueries } from "@/lib/queries/saved";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

// Whatever does not fit there counts as not given: then the view shows everything.
const searchSchema = z.object({ due: z.literal(true).optional().catch(undefined) });

export const Route = createFileRoute("/_app/s/$slug/saved")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ due: search.due === true }),
  loader: async ({ context, params, deps }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The list shows its loading and error states itself; the loader only shortens the way to it. Not awaited: the
      // tabs stay in view while the other list loads.
      void context.queryClient.prefetchInfiniteQuery(savedQueries.list(space.id, deps.due));
    }
  },
  component: Saved,
});

const ALL = "all";
const DUE = "due";

function Saved() {
  const texts = useMessages().saved;
  const space = useSpace();
  const due = Route.useSearch().due === true;
  const navigate = Route.useNavigate();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="saved" context={space.name}>
      <Tabs
        className="gap-4"
        value={due ? DUE : ALL}
        onValueChange={(value) => void navigate({ search: value === DUE ? { due: true } : {}, replace: true })}
      >
        <TabsList aria-label={texts.filter} className="self-start">
          <TabsTrigger value={ALL} data-testid="saved-all">
            {texts.all}
          </TabsTrigger>
          <TabsTrigger value={DUE} data-testid="saved-only-due">
            {texts.onlyDue}
          </TabsTrigger>
        </TabsList>
        <TabsContent value={due ? DUE : ALL} tabIndex={-1}>
          {/* Rows disappear once they are done: focus stays in the list. */}
          <FocusKeeper testId="saved-region">
            <SavedList key={due ? DUE : ALL} space={space} due={due} />
          </FocusKeeper>
        </TabsContent>
      </Tabs>
    </ContentPage>
  );
}
