import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Workflow } from "@/types";
import type { WorkflowEditor } from "./use-workflow-editor";
import { WorkflowStateBadge } from "./workflow-state-badge";

// The state of a workflow in the editor's header, with what changes it: "Publish" for a draft and for one the system
// switched off, "Make a draft" for one that is published or switched off. Publishing takes what is saved: it waits for
// unsaved changes. One this version does not know all of can only be made a draft.
export function WorkflowPublication({
  workflow,
  editor,
  editable,
}: {
  workflow: Workflow;
  editor: WorkflowEditor;
  editable: boolean;
}) {
  const texts = useMessages().workflows.editor;
  const busy = editor.publishing || editor.saving || editor.removing;
  return (
    <>
      <span className="sr-only">{texts.state}:</span>
      <WorkflowStateBadge workflow={workflow} />
      {workflow.state !== "published" && editable && (
        <Button
          size="sm"
          disabled={busy || editor.form.dirty}
          aria-busy={editor.publishing}
          onClick={editor.publish}
          data-testid="workflow-publish"
        >
          {texts.publish}
        </Button>
      )}
      {workflow.state !== "draft" && (
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={editor.unpublish}
          data-testid="workflow-unpublish"
        >
          {texts.unpublish}
        </Button>
      )}
    </>
  );
}
