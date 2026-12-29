import { Notice } from "@/components/layout/notice";
import { LIMITS } from "@/constants/limits";
import { cn } from "@/lib/utils";
import type { FilePreview } from "@/lib/workflow-files";
import { hostsCalled, labelFor, sendsMessageText, stepSummary, triggerDetail, unknownStepText } from "@/lib/workflows";
import { useMessages } from "@/messages";
import { useSummaryTexts } from "./use-summary-texts";

// How far a step inside a step branch stands in, by its depth.
const DEPTH = ["", "ps-4", "ps-8"];

// What a file does before it becomes a draft: its name, what starts it, its steps in a line each, and every host it
// would call, with the warning that a workflow from somebody else may send what it reads to their system (3.25).
export function WorkflowFilePreview({ preview }: { preview: FilePreview }) {
  const messages = useMessages();
  const texts = messages.workflows;
  const trigger = preview.trigger ?? { kind: "manual" as const };
  const summaryTexts = useSummaryTexts(trigger);
  const starts =
    preview.trigger === null
      ? texts.triggerUnknown
      : (triggerDetail(preview.trigger, texts.triggerDetail) ??
        labelFor(texts.trigger, preview.trigger.kind) ??
        texts.triggerUnknown);
  const hosts = hostsCalled(preview.steps);
  return (
    <section
      aria-label={texts.form.preview}
      className="flex flex-col gap-3 rounded-surface border border-border p-3"
      data-testid="workflow-file-preview"
      data-kind={preview.kind}
    >
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 text-label" data-testid="workflow-file-name">
          {preview.emoji !== "" && <span aria-hidden="true">{preview.emoji}</span>}
          {preview.name}
        </p>
        {preview.description !== "" && <p className="text-caption text-muted">{preview.description}</p>}
      </div>
      <p data-testid="workflow-file-trigger">{texts.form.starts({ trigger: starts })}</p>
      {preview.tooMany && (
        <p className="text-caption text-danger" data-testid="workflow-file-too-many">
          {texts.form.tooManySteps({ max: LIMITS.stepsPerWorkflow })}
        </p>
      )}
      {preview.lines.length === 0 ? (
        <p className="text-caption text-muted">{texts.form.noSteps}</p>
      ) : (
        <ol aria-label={texts.form.previewSteps} className="flex flex-col gap-1" data-testid="workflow-file-steps">
          {preview.lines.map((line) => (
            <li
              key={line.key}
              className={cn("text-caption", DEPTH[Math.min(line.depth, DEPTH.length - 1)])}
              data-testid="workflow-file-step"
              data-depth={line.depth}
            >
              {"step" in line
                ? stepSummary(line.step, summaryTexts, preview.names, trigger, preview.steps)
                : unknownStepText(texts.form.unknownStep, line.unknown)}
            </li>
          ))}
        </ol>
      )}
      {hosts.length > 0 && (
        <Notice tone="warning" title={texts.form.calls({ hosts: hosts.join(", ") })} testId="workflow-file-hosts">
          {texts.form.callsWarning}
          {sendsMessageText(preview.steps) && ` ${texts.form.sendsMessageText}`}
        </Notice>
      )}
    </section>
  );
}
