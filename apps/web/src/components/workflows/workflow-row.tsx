import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { formatDue } from "@/lib/format";
import { labelFor, scheduleNote, workflowStatus } from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { WorkflowEmoji } from "./workflow-emoji";
import { WorkflowStateBadge } from "./workflow-state-badge";

// A workflow in the list: emoji, name, what starts it, when a schedule runs next, in how many channels it is switched
// on, and its state with the reason it does not run. The row opens the editor.
export function WorkflowRow({ space, workflow }: { space: Space; workflow: Workflow }) {
  const texts = useMessages().workflows;
  const locale = useLocale();
  const { badge, reason } = workflowStatus(workflow);
  const note = scheduleNote(workflow);
  const details = [
    labelFor(texts.trigger, workflow.trigger.kind) ?? texts.triggerUnknown,
    ...(note?.kind === "next" ? [texts.nextRun({ when: formatDue(locale, note.at, new Date()) })] : []),
    texts.channelCount({ count: workflow.channelCount }),
  ];
  return (
    <li
      data-testid="workflow-row"
      data-workflow-id={workflow.id}
      data-name={workflow.name}
      data-state={badge}
      data-next-run-at={note?.kind === "next" ? note.at : undefined}
    >
      <Link
        to="/s/$slug/workflows/$workflowId"
        params={{ slug: space.slug, workflowId: workflow.id }}
        className="flex min-h-12 items-center gap-3 px-3 py-3 hover:bg-surface-raised"
        data-testid="workflow-link"
      >
        <WorkflowEmoji emoji={workflow.emoji} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2 text-label">
            <span className="truncate" data-testid="workflow-name">
              {workflow.name}
            </span>
            <WorkflowStateBadge workflow={workflow} />
          </span>
          <span className="text-caption text-muted" data-testid="workflow-details">
            {details.join(" · ")}
          </span>
          {reason !== null && (
            <span className="text-caption text-muted" data-testid="workflow-reason" data-reason={reason}>
              {texts.reason[reason]}
            </span>
          )}
        </span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </Link>
    </li>
  );
}
