import { Workflow } from "lucide-react";

// A workflow's emoji in a box of its own, or the sign for a workflow when it has none. Decoration: the name says it all.
export function WorkflowEmoji({ emoji }: { emoji: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-control border border-border bg-surface-raised"
    >
      {emoji === "" ? <Workflow className="size-4 text-muted" /> : emoji}
    </span>
  );
}
