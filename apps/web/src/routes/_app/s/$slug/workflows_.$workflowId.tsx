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
import { Button } from "@/components/ui/button";
import { RemoveWorkflow } from "@/components/workflows/remove-workflow";
import { useWorkflowEditor } from "@/components/workflows/use-workflow-editor";
import { WorkflowChannels } from "@/components/workflows/workflow-channels";
import { WorkflowForm } from "@/components/workflows/workflow-form";
import { WorkflowGaps } from "@/components/workflows/workflow-gaps";
import { WorkflowMenu } from "@/components/workflows/workflow-menu";
import { WorkflowPublication } from "@/components/workflows/workflow-publication";
import { WorkflowRuns } from "@/components/workflows/workflow-runs";
import { WorkflowSecret } from "@/components/workflows/workflow-secret";
import { LIMITS } from "@/constants/limits";
import { can } from "@/lib/permissions";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { workflowQueries } from "@/lib/queries/workflows";
import { isInUse } from "@/lib/spaces";
import { knowsWorkflow, workflowStatus } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";

export const Route = createFileRoute("/_app/s/$slug/workflows_/$workflowId")({
  loader: async ({ context, params, cause }) => {
    // The record loads when the editor opens. Not again while it stays open: a dialog adds a step to the history of
    // the same page, and closing the confirmation of removing would ask for the record the removal is ending.
    if (cause !== "enter") {
      return;
    }
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "integrations.manage")) {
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
  const allowed = can(space, "integrations.manage");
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
  // The area holds focus from "Try again" until the editor is there.
  return (
    <FocusKeeper className="flex-1" testId="workflow-page">
      {query.data === undefined ? (
        frame(<ErrorPanel error={query.error} onRetry={() => void query.refetch()} />)
      ) : (
        // A new workflow starts the form afresh. A reload that failed leaves the record that was read, with the error.
        <Editor
          key={workflowId}
          space={space}
          workflow={query.data}
          reloadError={query.isError ? query.error : null}
          onRetry={() => void query.refetch()}
        />
      )}
    </FocusKeeper>
  );
}

interface EditorProps {
  space: Space;
  workflow: Workflow;
  reloadError: unknown;
  onRetry: () => void;
}

function Editor({ space, workflow, reloadError, onRetry }: EditorProps) {
  const messages = useMessages();
  const texts = messages.workflows;
  const editor = useWorkflowEditor(space, workflow);
  const { badge, reason } = workflowStatus(workflow);
  // What this version does not know, the form could only lose (3.25): it shows the rest of the page without it.
  const editable = reason !== "newer_version" && knowsWorkflow(workflow);
  const stopped = reason !== null && (badge === "inactive" || reason === "newer_version");
  return (
    <ContentPage
      title={workflow.name}
      description={texts.editor.description}
      testId="workflow-editor"
      context={space.name}
      actions={
        <>
          <WorkflowPublication workflow={workflow} editor={editor} editable={editable} />
          <WorkflowMenu space={space} workflow={workflow} unsaved={editor.form.dirty} />
        </>
      }
    >
      <WorkflowGaps editor={editor} />
      {(reloadError !== null || editor.publishInvalid || editor.publishError !== null || stopped) && (
        <div className="flex flex-col gap-4">
          {reloadError !== null && (
            <div className="flex flex-col items-start gap-2">
              <ErrorNote error={reloadError} testId="workflow-reload-error" />
              <Button variant="secondary" size="sm" onClick={onRetry} data-testid="workflow-reload-retry">
                {messages.errorView.retry}
              </Button>
            </div>
          )}
          {stopped && (
            <Notice tone="warning" testId="workflow-inactive">
              <span data-reason={reason}>{texts.reason[reason]}</span>
            </Notice>
          )}
          {editor.publishInvalid && (
            <Notice tone="warning" role="alert" testId="workflow-publish-invalid">
              {texts.editor.publishInvalid}
            </Notice>
          )}
          {editor.publishError !== null && (
            <ErrorNote
              error={editor.publishError}
              testId="workflow-publish-error"
              overrides={{ posting_restricted: texts.editor.postingRestricted }}
            />
          )}
        </div>
      )}
      {editable ? (
        <WorkflowForm space={space} workflow={workflow} editor={editor} />
      ) : (
        <Notice tone="info" testId="workflow-not-editable">
          {texts.editor.notEditable}
        </Notice>
      )}
      <WorkflowSecret workflow={workflow} editor={editor} />
      <Section
        title={texts.channels.title}
        description={texts.channels.text({ max: LIMITS.channelsPerWorkflow })}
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
