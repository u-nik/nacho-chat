import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { MemberList } from "@/components/members/member-list";
import { useSpace } from "@/components/space/use-active-space";
import { memberQueries } from "@/lib/queries/members";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/members")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null) {
      // The list shows its loading and error states itself; the loader only shortens the way to the first page.
      await context.queryClient.prefetchInfiniteQuery(memberQueries.list(space.id));
    }
  },
  component: Members,
});

function Members() {
  const messages = useMessages();
  const space = useSpace();
  return (
    <ContentPage
      title={messages.members.title}
      description={messages.members.description}
      testId="members"
      context={space.name}
    >
      <FocusKeeper testId="members-region">
        <MemberList space={space} />
      </FocusKeeper>
    </ContentPage>
  );
}
