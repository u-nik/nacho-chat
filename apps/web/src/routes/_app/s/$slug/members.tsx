import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { GuestFilter } from "@/components/members/guest-filter";
import { MemberList } from "@/components/members/member-list";
import { useSpace } from "@/components/space/use-active-space";
import { seesWholeSpace } from "@/lib/permissions";
import { memberQueries } from "@/lib/queries/members";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";
import type { Role, Space } from "@/types";

// `role`: the filter is in the URL, where it survives a reload and can be shared; whatever is not a known filter counts
// as none. `profile`: "Your profile in this space" is open, at its colors, where the Space's header in the sidebar leads,
// or at what one's own profile card shows, where that card leads.
const searchSchema = z.object({
  role: z.enum(["guest"]).optional().catch(undefined),
  profile: z.enum(["colors", "details"]).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/members")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ role: search.role }),
  loader: async ({ context, params, deps }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null) {
      // The list shows its loading and error states itself; the loader only shortens the way to the first page.
      await context.queryClient.prefetchInfiniteQuery(memberQueries.list(space.id, guestFilter(space, deps.role)));
    }
  },
  component: Members,
});

// Only whoever sees the whole Space filters it: a guest's list is only who shares a conversation with them.
function guestFilter(space: Space, role: Extract<Role, "guest"> | undefined): Extract<Role, "guest"> | undefined {
  return seesWholeSpace(space.membership.role) ? role : undefined;
}

function Members() {
  const messages = useMessages();
  const space = useSpace();
  const { role } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const wholeSpace = seesWholeSpace(space.membership.role);
  const filter = guestFilter(space, role);
  return (
    <ContentPage
      title={messages.members.title}
      description={wholeSpace ? messages.members.description : messages.members.descriptionGuest}
      testId="members"
      context={space.name}
    >
      {wholeSpace && (
        <GuestFilter
          value={filter}
          onChange={(next) => void navigate({ search: next === undefined ? {} : { role: next }, replace: true })}
        />
      )}
      <FocusKeeper testId="members-region">
        <MemberList space={space} role={filter} />
      </FocusKeeper>
    </ContentPage>
  );
}
