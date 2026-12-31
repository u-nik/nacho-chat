import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { atLineStart, formatDateTime, formatDuration } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { workflowQueries } from "@/lib/queries/workflows";
import { cn } from "@/lib/utils";
import {
  labelFor,
  locateStep,
  positionText,
  runFailure,
  runOpen,
  runState,
  runWays,
  stepSummary,
} from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Space, Workflow, WorkflowRun } from "@/types";
import { useStepNames } from "./use-step-names";
import { useSummaryTexts } from "./use-summary-texts";

const STATE_BADGES = {
  queued: "neutral",
  running: "neutral",
  waiting: "neutral",
  succeeded: "accent",
  failed: "danger",
  cancelled: "muted",
  expired: "muted",
  stopped: "muted",
} as const;

interface RunRowProps {
  space: Space;
  workflow: Workflow;
  run: WorkflowRun;
  // The channel's name; null for one the person cannot see, undefined while it is not known.
  channelName: string | null | undefined;
  onCancel: (run: WorkflowRun) => void;
  busy: boolean;
}

// A run in the history: its channel, who started it, when, and its state; a failed one says why as a sentence, a stopped
// one at which step, a waiting one that it waits for a choice, with the way to its message where the person sees it, or
// until when it waits. The row opens to the steps the run executed, with their outcome and, for a step branch, the way
// the run took. One that has not ended can be cancelled.
export function RunRow({ space, workflow, run, channelName, onCancel, busy }: RunRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.runs;
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const state = runState(run.state);
  const failure = runFailure(run.failure);
  // The step the run failed at, as the workflow has it now; a run copies its steps, so it may be gone since.
  const failedAt = run.failedStepId === null ? null : locateStep(workflow.steps, run.failedStepId);
  // A pod of an earlier release does not say where a run stopped (undefined).
  const stoppedStep = run.state === "stopped" ? run.stoppedStepId : null;
  const stoppedAt = stoppedStep == null ? null : locateStep(workflow.steps, stoppedStep);
  const waitingUntil = run.state === "waiting" ? (run.waitingUntil ?? null) : null;
  // A run that failed or stopped inside a branch names it as the run took it once its steps are loaded, as its opened
  // steps do. The line loads nothing itself, so a page of such runs costs no request; until the row opens, the branch has
  // the name it has now, and an error loading the steps shows in the opened row.
  const taken = useQuery({ ...workflowQueries.run(space.id, workflow.id, run.id), enabled: false });
  const ways = runWays(taken.data?.steps ?? []);
  const channel =
    run.conversationId === null || channelName === null
      ? texts.hiddenChannel
      : `#${channelName ?? texts.unknownChannel}`;
  const startedBy =
    run.startedBy !== null
      ? texts.startedBy({ name: memberLabel(run.startedBy, messages.members.deletedAccount) })
      : run.conversationId === null
        ? texts.startedByHidden
        : texts.startedByNobody;
  const reason =
    failure === null
      ? null
      : failedAt !== null
        ? texts.failedAt({
            step: positionText(texts.stepTitle, texts.within, failedAt, ways),
            reason: texts.failure[failure],
          })
        : texts.failedStep({ reason: texts.failure[failure] });

  return (
    <li data-testid="workflow-run" data-run-id={run.id} data-state={run.state} data-open={open}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((current) => !current)}
          className="flex min-h-12 min-w-48 flex-1 items-center gap-3 py-1 text-left"
          data-testid="workflow-run-toggle"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn("size-4 shrink-0 text-muted transition-transform duration-(--dur-1)", open && "rotate-90")}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2 text-label">
              <span className="truncate" data-testid="workflow-run-channel">
                {channel}
              </span>
              <Badge
                variant={state === null ? "muted" : STATE_BADGES[state]}
                data-testid="workflow-run-state"
                data-state={run.state}
              >
                {state === null ? run.state : texts.state[state]}
              </Badge>
            </span>
            <span className="text-caption text-muted">
              {startedBy} · {formatDateTime(locale, run.startedAt)}
            </span>
            {reason !== null && (
              <span className="text-caption" data-testid="workflow-run-failure" data-failure={failure}>
                {reason}
              </span>
            )}
            {run.state === "stopped" && (
              <span
                className="text-caption"
                data-testid="workflow-run-stopped"
                data-position={stoppedAt?.position ?? 0}
                data-within={stoppedAt?.within?.kind}
              >
                {stoppedAt !== null
                  ? texts.stoppedAt({ step: positionText(texts.step, texts.within, stoppedAt, ways) })
                  : texts.stopped}
              </span>
            )}
            {run.state === "waiting" && (
              <span className="text-caption" data-testid="workflow-run-waiting" data-until={waitingUntil ?? undefined}>
                {waitingUntil === null
                  ? texts.waiting
                  : texts.waitingUntil({ time: formatDateTime(locale, waitingUntil) })}
              </span>
            )}
          </span>
        </button>
        {run.state === "waiting" && run.waitingFor != null && (
          <Link
            to="/s/$slug/c/$conversationId/m/$messageId"
            params={{
              slug: space.slug,
              conversationId: run.waitingFor.conversationId,
              messageId: run.waitingFor.messageId,
            }}
            className={buttonVariants({ variant: "outline", size: "sm" })}
            data-testid="workflow-run-message"
          >
            {texts.waitingLink}
          </Link>
        )}
        {runOpen(run) && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => onCancel(run)}
            data-testid="workflow-run-cancel"
          >
            {texts.cancel}
          </Button>
        )}
      </div>
      <div id={bodyId} hidden={!open} className="border-t border-border px-3 py-3">
        {open && <RunSteps space={space} workflow={workflow} runId={run.id} />}
      </div>
    </li>
  );
}

// What each executed step of a run came to, loaded when the row opens.
function RunSteps({ space, workflow, runId }: { space: Space; workflow: Workflow; runId: string }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.runs;
  const query = useQuery(workflowQueries.run(space.id, workflow.id, runId));
  const names = useStepNames(space, workflow.steps);
  const summaryTexts = useSummaryTexts(workflow.trigger);
  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted" data-testid="workflow-run-steps-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const steps = query.data.steps;
  const ways = runWays(steps);
  // A reload that failed leaves the steps that were read, with the error.
  const failure = query.isError && (
    <div className="flex flex-col items-start gap-2">
      <ErrorNote error={query.error} testId="workflow-run-steps-error" />
      <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
        {messages.errorView.retry}
      </Button>
    </div>
  );
  if (steps.length === 0) {
    return (
      <>
        {failure}
        <p className="text-caption text-muted" data-testid="workflow-run-steps-empty">
          {texts.noSteps}
        </p>
      </>
    );
  }
  return (
    <>
      {failure}
      <ol aria-label={texts.steps} className="flex flex-col gap-2" data-testid="workflow-run-steps">
        {steps.map((entry) => {
          const location = locateStep(workflow.steps, entry.stepId);
          const failure = runFailure(entry.failure);
          // A pod of an earlier release does not say which way a step branch took (undefined).
          const way = entry.branch ?? null;
          return (
            <li
              key={`${entry.stepId}-${entry.at}`}
              className="flex flex-col gap-1"
              data-testid="workflow-run-step"
              data-step-id={entry.stepId}
              data-outcome={entry.outcome}
              data-branch={way === null ? undefined : way.kind === "otherwise" ? "otherwise" : way.index}
            >
              <p className="flex flex-wrap items-center gap-2 text-label">
                <span>
                  {location === null
                    ? texts.stepRemoved
                    : texts.stepSummary({
                        step: positionText(texts.stepTitle, texts.within, location, ways),
                        summary: stepSummary(location.step, summaryTexts, names, workflow.trigger, workflow.steps),
                      })}
                </span>
                <Badge
                  variant={
                    entry.outcome === "failed"
                      ? "danger"
                      : entry.outcome === "expired" || entry.outcome === "stopped"
                        ? "muted"
                        : "neutral"
                  }
                >
                  {labelFor(texts.outcome, entry.outcome) ?? entry.outcome}
                </Badge>
              </p>
              {way !== null && (
                <p className="text-caption" data-testid="workflow-run-step-branch">
                  {way.kind === "otherwise"
                    ? texts.tookOtherwise
                    : way.name === undefined || way.name === ""
                      ? texts.tookNumbered({ position: (way.index ?? 0) + 1 })
                      : texts.took({ name: way.name })}
                </p>
              )}
              <p className="text-caption text-muted">{atLineStart(locale, formatDateTime(locale, entry.at))}</p>
              {entry.member != null && (
                <p className="text-caption" data-testid="workflow-run-step-member">
                  {texts.filledBy({ name: memberLabel(entry.member, messages.members.deletedAccount) })}
                </p>
              )}
              {/* Only a call has a duration; a pod of the previous release names none. */}
              {entry.durationMs != null && (
                <p className="text-caption text-muted" data-testid="workflow-run-step-call" data-status={entry.status}>
                  {entry.status == null
                    ? texts.noAnswer({ duration: formatDuration(locale, entry.durationMs) })
                    : texts.call({ status: String(entry.status), duration: formatDuration(locale, entry.durationMs) })}
                </p>
              )}
              {failure !== null && (
                <p className="text-caption" data-testid="workflow-run-step-failure" data-failure={failure}>
                  {texts.failure[failure]}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
