import { Badge } from "@/components/ui/badge";
import { workflowStatus } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Workflow } from "@/types";

const VARIANTS = { draft: "muted", published: "accent", inactive: "warning" } as const;

// A workflow's state: draft, published, or not running; the reason stands next to it as a sentence.
export function WorkflowStateBadge({ workflow }: { workflow: Pick<Workflow, "state" | "inactiveReason"> }) {
  const texts = useMessages().workflows;
  const { badge } = workflowStatus(workflow);
  return (
    <Badge variant={VARIANTS[badge]} data-testid="workflow-state" data-state={badge}>
      {texts.badge[badge]}
    </Badge>
  );
}
