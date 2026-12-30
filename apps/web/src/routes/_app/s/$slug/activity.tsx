import { createFileRoute } from "@tanstack/react-router";
import { ActivityView } from "@/components/activity/activity-view";
import { ContentPage } from "@/components/layout/content-page";
import { useSpace } from "@/components/space/use-active-space";
import { ACTIVITY_TABS, type ActivityTab, activityFilter } from "@/lib/activity";
import { activityQueries } from "@/lib/queries/activity";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

// Whatever does not fit there counts as not given: then the view shows everything.
const searchSchema = z.object({
  show: z.enum(ACTIVITY_TABS).optional().catch(undefined),
  unread: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/activity")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ tab: search.show ?? "all", unread: search.unread === true }),
  loader: async ({ context, params, deps }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The list shows its loading and error states itself; the loader only shortens the way to it. Not awaited: the
      // tabs stay in view while another list loads.
      void context.queryClient.prefetchInfiniteQuery(
        activityQueries.list(space.id, activityFilter(deps.tab, deps.unread)),
      );
    }
  },
  component: Activity,
});

function Activity() {
  const texts = useMessages().activity;
  const space = useSpace();
  const { show, unread } = Route.useSearch();
  const navigate = Route.useNavigate();
  const open = (tab: ActivityTab, onlyUnread: boolean) =>
    void navigate({
      search: { ...(tab === "all" ? {} : { show: tab }), ...(onlyUnread ? { unread: true } : {}) },
      replace: true,
    });
  const tab = show ?? "all";
  return (
    <ContentPage title={texts.title} description={texts.description} testId="activity" context={space.name}>
      <ActivityView
        key={space.id}
        space={space}
        tab={tab}
        unread={unread === true}
        onTab={(next) => open(next, unread === true)}
        onUnread={(next) => open(tab, next)}
      />
    </ContentPage>
  );
}
