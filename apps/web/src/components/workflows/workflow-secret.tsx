import { Copy, KeyRound } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/form/form-dialog";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { webRequests } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Workflow } from "@/types";
import type { WorkflowEditor } from "./use-workflow-editor";

interface WorkflowSecretProps {
  workflow: Workflow;
  editor: WorkflowEditor;
}

// The secret that signs the web requests of a workflow: "New secret" once it has one, and the dialog that shows a secret
// once, after the save that created it or after "New secret". A workflow without web request steps shows nothing.
export function WorkflowSecret({ workflow, editor }: WorkflowSecretProps) {
  const texts = useMessages().workflows.editor.secret;
  const region = useRef<HTMLDivElement>(null);
  const calls = workflow.hasSecret || webRequests(editor.form.draft.steps).length > 0;
  return (
    <>
      {calls && (
        <Section title={texts.title} description={texts.text} testId="workflow-secret-section">
          <div ref={region} className="flex flex-wrap items-center gap-4" data-testid="workflow-secret">
            {workflow.hasSecret ? (
              <Button
                variant="secondary"
                disabled={editor.reissuing || editor.saving || editor.publishing}
                onClick={editor.reissue}
                data-testid="workflow-secret-reissue"
              >
                <KeyRound aria-hidden="true" />
                {texts.button}
              </Button>
            ) : (
              <p className="text-caption text-muted" data-testid="workflow-secret-none">
                {texts.none}
              </p>
            )}
          </div>
        </Section>
      )}
      <FormDialog
        open={editor.secret !== null}
        onOpenChange={(open) => {
          if (!open) {
            editor.closeSecret();
          }
        }}
        title={texts.dialogTitle}
        description={texts.dialogDescription}
        size="md"
        testId="workflow-secret-dialog"
        fallbackFocus={() => region.current}
      >
        {editor.secret !== null && <ShownSecret secret={editor.secret.value} reissued={editor.secret.reissued} />}
      </FormDialog>
    </>
  );
}

// Closing asks first until the secret is copied or put aside with "Done".
function ShownSecret({ secret, reissued }: { secret: string; reissued: boolean }) {
  const texts = useMessages().workflows.editor.secret;
  const close = useCloseFormDialog();
  const [confirmed, setConfirmed] = useState(false);
  useFormDialogGuard({ dirty: !confirmed, busy: false });
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setConfirmed(true);
      toast.success(texts.copied, { testId: "toast-workflow-secret-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the secret is already selected for that.
      input.current?.select();
      toast.error(texts.copyFailed, { testId: "toast-workflow-secret-copy-failed" });
    }
  };

  return (
    <Notice
      tone="warning"
      role="status"
      title={reissued ? texts.reissuedTitle : texts.createdTitle}
      testId="created-workflow-secret"
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setConfirmed(true);
            close();
          }}
          data-testid="created-workflow-secret-done"
        >
          {texts.done}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>{reissued ? texts.reissuedWarning : texts.warning}</p>
        <Label htmlFor={id} className="sr-only">
          {texts.label}
        </Label>
        <div className="flex flex-wrap gap-2">
          <Input
            ref={input}
            id={id}
            readOnly
            value={secret}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 font-mono text-code"
            data-testid="created-workflow-secret-value"
          />
          <Button onClick={() => void copy()} data-testid="created-workflow-secret-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        </div>
        <p className="text-caption">{texts.signature}</p>
      </div>
    </Notice>
  );
}
