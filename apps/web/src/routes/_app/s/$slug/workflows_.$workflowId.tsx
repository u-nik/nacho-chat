import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ContentPage } from "@/components/layout/content-page";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { useSpace } from "@/components/space/use-active-space";
import { RemoveWorkflow } from "@/components/workflows/remove-workflow";
import { useWorkflowEditor } from "@/components/workflows/use-workflow-editor";
import { WorkflowChannels } from "@/components/workflows/workflow-channels";
import { WorkflowForm } from "@/components/workflows/workflow-form";
import { WorkflowPublication } from "@/components/workflows/workflow-publication";
import { WorkflowRuns } from "@/components/workflows/workflow-runs";
import { LIMITS } from "@/constants/limits";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { workflowQueries } from "@/lib/queries/workflows";
import { canManageWorkflows, workflowStatus } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";

export const Route = createFileRoute("/_app/s/$slug/workflows_/$workflowId")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && space.deletion == null && canManageWorkflows(space.membership.role, space.settings)) {
      await context.queryClient.prefetchQuery(workflowQueries.detail(space.id, params.workflowId));
    }
  },
  component: WorkflowPage,
});

// The editor of one workflow (3.25), for whoever may manage bots: about it, what starts it, its steps, the channels it is
// switched on in and its runs.
function WorkflowPage() {
  const messages = useMessages();
  const space = useSpace();
  const { workflowId } = Route.useParams();
  const texts = messages.workflows.editor;
  const allowed = canManageWorkflows(space.membership.role, space.settings);
  const query = useQuery({ ...workflowQueries.detail(space.id, workflowId), enabled: allowed });
  const frame = (content: ReactNode) => (
    <ContentPage title={texts.title} description={texts.description} testId="workflow-editor" context={space.name}>
      {content}
    </ContentPage>
  );
  if (!allowed) {
    return frame(
      <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
        {messages.noAccess.workflows}
      </Notice>,
    );
  }
  if (query.isPending) {
    return frame(
      <p role="status" className="text-muted" data-testid="workflow-pending">
        {messages.loading}
      </p>,
    );
  }
  if (query.data === undefined) {
    return frame(
      <FocusKeeper>
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      </FocusKeeper>,
    );
  }
  // A new workflow starts the form afresh.
  return <Editor key={workflowId} space={space} workflow={query.data} />;
}

function Editor({ space, workflow }: { space: Space; workflow: Workflow }) {
  const messages = useMessages();
  const texts = messages.workflows;
  const editor = useWorkflowEditor(space, workflow);
  const { badge, reason } = workflowStatus(workflow);
  return (
    <ContentPage
      title={workflow.name}
      description={texts.editor.description}
      testId="workflow-editor"
      context={space.name}
      actions={<WorkflowPublication workflow={workflow} editor={editor} />}
    >
      {(editor.publishInvalid || editor.publishError !== null || (badge === "inactive" && reason !== null)) && (
        <div className="flex flex-col gap-4">
          {badge === "inactive" && reason !== null && (
            <Notice tone="warning" testId="workflow-inactive">
              <span data-reason={reason}>{texts.reason[reason]}</span>
            </Notice>
          )}
          {editor.publishInvalid && (
            <Notice tone="warning" role="alert" testId="workflow-publish-invalid">
              {texts.editor.publishInvalid}
            </Notice>
          )}
          {editor.publishError !== null && <ErrorNote error={editor.publishError} testId="workflow-publish-error" />}
        </div>
      )}
      <WorkflowForm space={space} workflow={workflow} editor={editor} />
      <Section
        title={texts.channels.title}
        description={texts.channels.text(LIMITS.channelsPerWorkflow)}
        testId="workflow-channels-section"
      >
        <FocusKeeper testId="workflow-channels-region">
          <WorkflowChannels space={space} workflow={workflow} />
        </FocusKeeper>
      </Section>
      <Section title={texts.runs.title} description={texts.runs.text} testId="workflow-runs-section">
        <FocusKeeper testId="workflow-runs-region">
          <WorkflowRuns space={space} workflow={workflow} />
        </FocusKeeper>
      </Section>
      <RemoveWorkflow editor={editor} />
    </ContentPage>
  );
}
