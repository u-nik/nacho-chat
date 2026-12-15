import { useQuery } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { workflowQueries } from "@/lib/queries/workflows";
import { startableWorkflows } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Space } from "@/types";

interface StartWorkflowMenuProps {
  space: Space;
  conversationId: string;
  disabled: boolean;
  onStart: (workflow: ChannelWorkflow) => void;
}

// The lightning in the composer box: the workflows that start by hand in this channel, each with emoji, name and
// description. Absent where there is none, and while the list is not there: a pod that does not know the routes yet
// answers 404, and then there is nothing to start (specification 9).
export function StartWorkflowMenu({ space, conversationId, disabled, onStart }: StartWorkflowMenuProps) {
  const texts = useMessages().workflows.start;
  const { data } = useQuery(workflowQueries.inChannel(space.id, conversationId));
  const workflows = startableWorkflows(data?.items ?? []);
  if (workflows.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.label}
        title={texts.label}
        disabled={disabled}
        className={buttonVariants({ variant: "ghost", size: "iconLg" })}
        data-testid="composer-workflows"
      >
        <Zap aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-72 max-w-xs" data-testid="composer-workflows-content">
        <DropdownMenuLabel>{texts.menu}</DropdownMenuLabel>
        {workflows.map((workflow) => (
          <DropdownMenuItem
            key={workflow.id}
            onSelect={() => onStart(workflow)}
            className="items-start"
            data-testid="composer-workflow"
            data-workflow-id={workflow.id}
            data-name={workflow.name}
          >
            <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center">
              {workflow.emoji === "" ? <Zap className="text-muted" /> : workflow.emoji}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{workflow.name}</span>
              {workflow.description !== "" && (
                <span className="line-clamp-2 text-caption text-muted">{workflow.description}</span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
