import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { MemberList } from "@/components/members/member-list";
import { useSpace } from "@/components/space/use-active-space";
import { memberQueries } from "@/lib/queries/members";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// `profile`: "Your profile in this space" is open at its colors, where the Space's header in the sidebar leads.
const searchSchema = z.object({
  profile: z.literal("colors").optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/members")({
  validateSearch: searchSchema,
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
