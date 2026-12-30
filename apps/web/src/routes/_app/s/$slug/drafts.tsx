import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { DraftList } from "@/components/drafts/draft-list";
import { useShownDrafts } from "@/components/drafts/use-draft-sync";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { ScheduledList } from "@/components/scheduled/scheduled-list";
import { useSpace } from "@/components/space/use-active-space";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { draftQueries } from "@/lib/queries/drafts";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

// The tab is in the address: a notice about a scheduled message leads to that one. Anything else counts as the drafts.
const searchSchema = z.object({
  tab: z.literal("scheduled").optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/drafts")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The lists show their loading and error states themselves; the loader only shortens the way to them.
      await Promise.all([
        context.queryClient.prefetchQuery(draftQueries.list(space.id)),
        context.queryClient.prefetchQuery(scheduledQueries.list(space.id)),
      ]);
    }
  },
  component: DraftsAndScheduled,
});

function TabCount({ count }: { count: number }) {
  return count === 0 ? null : <Badge variant="count">{count}</Badge>;
}

// Everything the person has written in the Space and not sent: what they have begun, and what goes out later.
function DraftsAndScheduled() {
  const messages = useMessages();
  const texts = messages.drafts;
  const space = useSpace();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const drafts = useShownDrafts(space.id);
  const { data: scheduled } = useQuery(scheduledQueries.list(space.id));
  return (
    <ContentPage title={texts.title} description={texts.description} testId="drafts-page" context={space.name}>
      <Tabs
        value={tab ?? "drafts"}
        onValueChange={(value) =>
          void navigate({ search: value === "scheduled" ? { tab: "scheduled" } : {}, replace: true })
        }
        className="gap-4"
      >
        <TabsList aria-label={texts.tabs} className="self-start max-md:self-stretch">
          <TabsTrigger value="drafts" className="px-3" data-testid="tab-drafts">
            {texts.tab}
            <TabCount count={drafts.length} />
          </TabsTrigger>
          <TabsTrigger value="scheduled" className="px-3" data-testid="tab-scheduled">
            {messages.scheduled.title}
            <TabCount count={scheduled?.items.length ?? 0} />
          </TabsTrigger>
        </TabsList>
        {/* Rows disappear when their message goes out or they are deleted: focus stays in the list. */}
        <TabsContent value="drafts" data-testid="drafts">
          <FocusKeeper testId="drafts-region">
            <DraftList space={space} />
          </FocusKeeper>
        </TabsContent>
        <TabsContent value="scheduled" data-testid="scheduled">
          <FocusKeeper testId="scheduled-region">
            <ScheduledList space={space} />
          </FocusKeeper>
        </TabsContent>
      </Tabs>
    </ContentPage>
  );
}
