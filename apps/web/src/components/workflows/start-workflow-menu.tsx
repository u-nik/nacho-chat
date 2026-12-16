import { RotateCw, Zap } from "lucide-react";
import { useRef } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { ChannelWorkflow } from "@/types";

interface StartWorkflowMenuProps {
  workflows: readonly ChannelWorkflow[];
  // Why the workflows could not be loaded: the menu says so and offers to try again.
  error: unknown;
  onRetry: () => void;
  disabled: boolean;
  onStart: (workflow: ChannelWorkflow) => void;
  // After a start, work continues in the text field: the button is disabled while the start is on its way.
  onPicked: () => void;
}

// The lightning in the composer box: the workflows that start by hand in this channel, each with emoji, name and
// description. Absent where there is none.
export function StartWorkflowMenu({ workflows, error, onRetry, disabled, onStart, onPicked }: StartWorkflowMenuProps) {
  const messages = useMessages();
  const texts = messages.workflows.start;
  const picked = useRef(false);
  if (workflows.length === 0 && error === null) {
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
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-72 max-w-xs"
        onCloseAutoFocus={(event) => {
          if (picked.current) {
            picked.current = false;
            event.preventDefault();
            onPicked();
          }
        }}
        data-testid="composer-workflows-content"
      >
        <DropdownMenuLabel>{texts.menu}</DropdownMenuLabel>
        {error !== null && (
          <>
            <div className="p-2">
              <ErrorNote error={error} testId="composer-workflows-error" />
            </div>
            <DropdownMenuItem
              onSelect={() => {
                // An answer without workflows takes the lightning away: focus goes to the field instead.
                picked.current = true;
                onRetry();
              }}
              data-testid="composer-workflows-retry"
            >
              <RotateCw aria-hidden="true" />
              {messages.errorView.retry}
            </DropdownMenuItem>
          </>
        )}
        {workflows.map((workflow) => (
          <DropdownMenuItem
            key={workflow.id}
            onSelect={() => {
              picked.current = true;
              onStart(workflow);
            }}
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
