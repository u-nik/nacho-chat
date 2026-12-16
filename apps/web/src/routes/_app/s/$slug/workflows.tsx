import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { useSpace } from "@/components/space/use-active-space";
import { WorkflowList } from "@/components/workflows/workflow-list";
import { LIMITS } from "@/constants/limits";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { workflowQueries } from "@/lib/queries/workflows";
import { canManageWorkflows } from "@/lib/workflows";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/workflows")({
  loader: async ({ context, params, cause }) => {
    // The list loads when it opens, not when the pointer passes its link, nor again when a dialog adds a step to the
    // history of the page.
    if (cause !== "enter") {
      return;
    }
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null && canManageWorkflows(space.membership.role, space.settings)) {
      await context.queryClient.prefetchInfiniteQuery(workflowQueries.list(space.id));
    }
  },
  component: Workflows,
});

// The workflows of the Space (3.25), for whoever may manage bots.
function Workflows() {
  const messages = useMessages();
  const space = useSpace();
  const texts = messages.workflows;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="workflows" context={space.name}>
      {canManageWorkflows(space.membership.role, space.settings) ? (
        <Section title={texts.title} description={texts.text(LIMITS.workflowsPerSpace)}>
          <FocusKeeper testId="workflows-region">
            <WorkflowList space={space} />
          </FocusKeeper>
        </Section>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.workflows}
        </Notice>
      )}
    </ContentPage>
  );
}
