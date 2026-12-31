import { Trash2 } from "lucide-react";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { WorkflowEditor } from "./use-workflow-editor";

// Removing a workflow: it asks first and says what ends with it, its activations and its runs that have not ended.
export function RemoveWorkflow({ editor }: { editor: WorkflowEditor }) {
  const texts = useMessages().workflows.editor.remove;
  return (
    <Section title={texts.title} testId="workflow-remove-section">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-surface border border-danger p-4">
        <p className="min-w-0 flex-1 basis-48 text-caption text-muted">{texts.text}</p>
        <Button
          variant="danger"
          disabled={editor.removing || editor.saving || editor.publishing}
          onClick={editor.remove}
          data-testid="workflow-remove"
        >
          <Trash2 aria-hidden="true" />
          {texts.button}
        </Button>
      </div>
    </Section>
  );
}
