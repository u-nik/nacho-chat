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
          aria-label={texts.label({ name: workflow.name })}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
          data-testid="workflow-menu"
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="workflow-menu-content">
          <DropdownMenuItem
            disabled={unsaved}
            onSelect={() => setDuplicating(true)}
            data-testid="workflow-duplicate"
            data-disabled-reason={unsaved ? "unsaved" : undefined}
          >
            <Copy aria-hidden="true" />
            <MenuLabel label={texts.duplicate} reason={unsaved ? texts.saveFirst : null} />
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={unsaved || download.busy}
            onSelect={download.start}
            data-testid="workflow-export"
            data-disabled-reason={unsaved ? "unsaved" : undefined}
          >
            <Download aria-hidden="true" />
            <MenuLabel label={texts.export} reason={unsaved ? texts.saveFirst : null} />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DuplicateWorkflowDialog space={space} workflow={workflow} open={duplicating} onOpenChange={setDuplicating} />
    </>
  );
}

// The label of an item, with the reason it is disabled below it, as "Add step" says why a step is not offered.
function MenuLabel({ label, reason }: { label: string; reason: string | null }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{label}</span>
      {reason !== null && <span className="text-caption text-muted">{reason}</span>}
    </span>
  );
}
