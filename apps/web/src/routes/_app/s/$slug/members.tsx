import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { MemberList } from "@/components/members/member-list";
import { RoleFilter } from "@/components/members/role-filter";
import { useSpace } from "@/components/space/use-active-space";
import { Button } from "@/components/ui/button";
import { BUILT_IN_ROLES } from "@/constants/roles";
import { seesWholeSpace } from "@/lib/permissions";
import { memberQueries } from "@/lib/queries/members";
import { roleQueries } from "@/lib/queries/roles";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { builtInRole } from "@/lib/roles";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";

// `role`: the filter is in the URL, where it survives a reload and can be shared: the name of a built-in role or the ID of
// one of the Space; whatever is no role counts as none. `profile`: "Your profile in this space" is open, at its colors,
// where the Space's header in the sidebar leads, or at what one's own profile card shows, where that card leads.
const searchSchema = z.object({
  role: z
    .union([z.enum(BUILT_IN_ROLES), z.uuid()])
    .optional()
    .catch(undefined),
  profile: z.enum(["colors", "details"]).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/members")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ role: search.role }),
  loader: async ({ context, params, deps }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The page shows the loading and error states itself; the loader only shortens the way to the first page. The
      // roles come first: a filter by one that is gone shows everybody.
      if (seesWholeSpace(space.membership.role)) {
        await context.queryClient.prefetchQuery(roleQueries.list(space.id));
      }
      const roles = context.queryClient.getQueryData(roleQueries.list(space.id).queryKey);
      await context.queryClient.prefetchInfiniteQuery(
        memberQueries.list(space.id, roleFilter(space, roles?.items, deps.role)),
      );
    }
  },
  component: Members,
});

// Only whoever sees the whole Space filters it: a guest's list is only who shares a conversation with them. A role of the
// Space that no longer exists filters nothing.
function roleFilter(
  space: Space,
  roles: readonly SpaceRole[] | undefined,
  role: string | undefined,
): string | undefined {
  if (role === undefined || !seesWholeSpace(space.membership.role)) {
    return undefined;
  }
  const gone = builtInRole(role) === null && roles !== undefined && !roles.some((entry) => entry.id === role);
  return gone ? undefined : role;
}

function Members() {
  const messages = useMessages();
  const space = useSpace();
  const { role } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const wholeSpace = seesWholeSpace(space.membership.role);
  const roles = useQuery({ ...roleQueries.list(space.id), enabled: wholeSpace });
  const filter = roleFilter(space, roles.data?.items, role);
  return (
    <ContentPage
      title={messages.members.title}
      description={wholeSpace ? messages.members.description : messages.members.descriptionGuest}
      testId="members"
      context={space.name}
    >
      {wholeSpace && (
        <div className="flex flex-col gap-4">
          <RoleFilter
            value={filter}
            onChange={(next) => void navigate({ search: next === undefined ? {} : { role: next }, replace: true })}
            roles={roles.data?.items}
          />
          {/* Without them the list still shows everybody; who has which role of the Space cannot be changed. */}
          {roles.isError && roles.data === undefined && (
            <Notice
              tone="warning"
              role="alert"
              actions={
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={roles.isFetching}
                  onClick={() => void roles.refetch()}
                  data-testid="member-roles-retry"
                >
                  {messages.errorView.retry}
                </Button>
              }
              testId="member-roles-error"
            >
              {messages.members.rolesFailed}
            </Notice>
          )}
        </div>
      )}
      <FocusKeeper testId="members-region">
        <MemberList space={space} roles={roles.data?.items} role={filter} />
      </FocusKeeper>
    </ContentPage>
  );
}
