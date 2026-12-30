import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Notice } from "@/components/layout/notice";
import { CreateRoleForm } from "@/components/roles/create-role-form";
import { OwnersOnly } from "@/components/roles/owners-only";
import { useSpace } from "@/components/space/use-active-space";
import { BUILT_IN_ROLES } from "@/constants/roles";
import { can, canEditRoles } from "@/lib/permissions";
import { roleQueries } from "@/lib/queries/roles";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

// `from`: the role to begin with, as "Duplicate" on its page names it; whatever is no role counts as none.
const searchSchema = z.object({
  from: z
    .union([z.enum(BUILT_IN_ROLES), z.uuid()])
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/roles_/new")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && canEditRoles(space.membership.role)) {
      await context.queryClient.prefetchQuery(roleQueries.list(space.id));
    }
  },
  component: NewRole,
});

// A new role of the Space, for owners.
function NewRole() {
  const messages = useMessages();
  const space = useSpace();
  const { from } = Route.useSearch();
  const texts = messages.roleEditor;
  const allowed = canEditRoles(space.membership.role);
  const query = useQuery({ ...roleQueries.list(space.id), enabled: allowed });
  return (
    <ContentPage title={texts.new.title} description={texts.page.descriptionNew} testId="new-role" context={space.name}>
      {allowed ? (
        <>
          <FocusKeeper testId="new-role-region">
            {query.data !== undefined ? (
              <CreateRoleForm key={from} space={space} roles={query.data} from={from} />
            ) : query.isPending ? (
              <LoadingLines label={messages.loading} testId="new-role-pending" />
            ) : (
              <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
            )}
          </FocusKeeper>
          <OwnersOnly />
        </>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {can(space, "space.manage") ? texts.own.readOnly : messages.noAccess.roles}
        </Notice>
      )}
    </ContentPage>
  );
}
