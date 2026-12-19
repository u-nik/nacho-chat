import { Copy, Download, Ellipsis } from "lucide-react";
import { useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { DuplicateWorkflowDialog } from "./duplicate-workflow-dialog";
import { useWorkflowExport } from "./use-workflow-export";

interface WorkflowMenuProps {
  space: Space;
  workflow: Workflow;
  // The editor holds changes that are not saved: both take what is saved, so they wait, as publishing does.
  unsaved: boolean;
}

// The editor's menu: "Duplicate", a draft from a copy, and "Export", the workflow as a file (3.25).
export function WorkflowMenu({ space, workflow, unsaved }: WorkflowMenuProps) {
  const texts = useMessages().workflows.menu;
  const [duplicating, setDuplicating] = useState(false);
  const download = useWorkflowExport(space, workflow);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={texts.label(workflow.name)}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
          data-testid="workflow-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="workflow-menu-content">
          <DropdownMenuItem disabled={unsaved} onSelect={() => setDuplicating(true)} data-testid="workflow-duplicate">
            <Copy aria-hidden="true" />
            {texts.duplicate}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={unsaved || download.busy} onSelect={download.start} data-testid="workflow-export">
            <Download aria-hidden="true" />
            {texts.export}
          </DropdownMenuItem>
          {unsaved && (
            <p className="px-2 py-1 text-caption text-muted" data-testid="workflow-menu-unsaved">
              {texts.saveFirst}
            </p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DuplicateWorkflowDialog space={space} workflow={workflow} open={duplicating} onOpenChange={setDuplicating} />
    </>
  );
}
