import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { RoleList } from "@/components/roles/role-list";
import { useSpace } from "@/components/space/use-active-space";
import { can } from "@/lib/permissions";
import { roleQueries } from "@/lib/queries/roles";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/roles")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "space.manage")) {
      await context.queryClient.prefetchQuery(roleQueries.list(space.id));
    }
  },
  component: Roles,
});

// Who may what in the Space (3.3), for whoever looks after it.
function Roles() {
  const messages = useMessages();
  const space = useSpace();
  const texts = messages.roleEditor;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="roles" context={space.name}>
      {can(space, "space.manage") ? (
        <FocusKeeper testId="roles-region">
          <RoleList space={space} />
        </FocusKeeper>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.roles}
        </Notice>
      )}
    </ContentPage>
  );
}
