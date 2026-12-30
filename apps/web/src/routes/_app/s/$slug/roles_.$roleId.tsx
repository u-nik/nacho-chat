import { useIsMutating, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { Area } from "@/components/layout/area";
import { ContentPage } from "@/components/layout/content-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Notice } from "@/components/layout/notice";
import { BuiltInRoleForm } from "@/components/roles/built-in-role-form";
import { DeleteRole } from "@/components/roles/delete-role";
import { DuplicateRole } from "@/components/roles/duplicate-role";
import { FixedPermissions } from "@/components/roles/fixed-permissions";
import { OwnersOnly } from "@/components/roles/owners-only";
import { RoleForm } from "@/components/roles/role-form";
import { RolePeople } from "@/components/roles/role-people";
import { RoleView } from "@/components/roles/role-view";
import { useSpace } from "@/components/space/use-active-space";
import { buttonVariants } from "@/components/ui/button";
import { can, canEditRoles } from "@/lib/permissions";
import { ROLE_PATH, roleQueries } from "@/lib/queries/roles";
import { loadSpaceBySlug, spaceQueries } from "@/lib/queries/spaces";
import { builtInRole, isSwitched, listedPermissions, memberCountOf } from "@/lib/roles";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

// `roleId`: the name of a built-in role or the ID of one of the Space (lib/roles.ts, roleKey).
export const Route = createFileRoute("/_app/s/$slug/roles_/$roleId")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space === null || !isInUse(space) || !can(space, "space.manage")) {
      return;
    }
    const role = builtInRole(params.roleId);
    await Promise.all([
      context.queryClient.prefetchQuery(roleQueries.list(space.id)),
      // What members and guests may is stored in the Space: the form needs data and ETag from one response.
      ...(role !== null && isSwitched(role) ? [context.queryClient.prefetchQuery(spaceQueries.detail(space.id))] : []),
    ]);
  },
  component: RolePage,
});

// The page of one role: what it allows, who has it and what only owners may. Owners change the roles of the Space;
// whoever looks after the Space changes what members and guests may.
function RolePage() {
  const messages = useMessages();
  const space = useSpace();
  const { roleId } = Route.useParams();
  const texts = messages.roleEditor;
  const allowed = can(space, "space.manage");
  const query = useQuery({ ...roleQueries.list(space.id), enabled: allowed });
  const builtIn = builtInRole(roleId);
  const role = query.data?.items.find((entry) => entry.id === roleId);
  const count = query.data === undefined ? null : memberCountOf(query.data, roleId);
  // Whoever has just deleted the role is on the way to the list and does not hear that it no longer exists.
  const deleting = useIsMutating({ mutationKey: ["delete", ROLE_PATH] }) > 0;
  const editable = canEditRoles(space.membership.role);
  const region = useRef<HTMLDivElement>(null);
  const fallbackFocus = () => region.current;
  const actions = editable && count !== null && (
    <>
      {/* Guests are never given a role of the Space, so none begins with theirs. */}
      {builtIn !== "guest" && <DuplicateRole space={space} roleId={roleId} />}
      {role !== undefined && <DeleteRole key={role.id} space={space} role={role} fallbackFocus={fallbackFocus} />}
    </>
  );
  const permissions = (): ReactNode => {
    if (role !== undefined) {
      return editable ? (
        <RoleForm key={role.id} space={space} role={role} fallbackFocus={fallbackFocus} />
      ) : (
        <RoleView role={role} />
      );
    }
    if (builtIn !== null && isSwitched(builtIn)) {
      return (
        <Area pending={<LoadingLines label={texts.page.pending} testId="role-settings-pending" />}>
          <BuiltInRoleForm key={builtIn} space={space} role={builtIn} fallbackFocus={fallbackFocus} />
        </Area>
      );
    }
    return (
      builtIn !== null &&
      query.data !== undefined && (
        <FixedPermissions role={builtIn} permissions={listedPermissions(query.data, builtIn)} />
      )
    );
  };
  return (
    <ContentPage
      title={role?.name ?? (builtIn === null ? texts.title : messages.roles[builtIn])}
      description={texts.page.description}
      testId="role"
      context={space.name}
      {...(actions === false ? {} : { actions })}
    >
      <FocusKeeper ref={region} className="flex flex-col gap-12" testId="role-region">
        {!allowed ? (
          <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
            {messages.noAccess.roles}
          </Notice>
        ) : query.isPending || (count === null && deleting) ? (
          <LoadingLines label={texts.page.pending} testId="role-pending" />
        ) : query.data === undefined ? (
          <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
        ) : count === null ? (
          <Notice
            tone="warning"
            actions={
              <Link
                to="/s/$slug/roles"
                params={{ slug: space.slug }}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                data-testid="role-gone-back"
              >
                {texts.page.back}
              </Link>
            }
            testId="role-gone"
          >
            {texts.page.gone}
          </Notice>
        ) : (
          <>
            <RolePeople space={space} roleId={roleId} memberCount={count} />
            {permissions()}
            <OwnersOnly />
          </>
        )}
      </FocusKeeper>
    </ContentPage>
  );
}
