import { Notice } from "@/components/layout/notice";
import { gapKind, gapStep, valueAt } from "@/lib/workflow-files";
import { locateStep, positionText, runWays } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Schema, WorkflowStep } from "@/types";
import type { WorkflowEditor } from "./use-workflow-editor";

const NO_WAYS = runWays([]);

// Above the editor of a draft made from a file, a copy or a template: where it came from, and each place that still
// needs a choice, with the step it belongs to and the name the original gave what stood there (3.25). The places
// themselves are marked at their fields; the notice goes once every one is chosen.
export function WorkflowGaps({ editor }: { editor: WorkflowEditor }) {
  const messages = useMessages();
  const texts = messages.workflows;
  const arrival = editor.arrival;
  if (arrival === null || arrival.open.length === 0) {
    return null;
  }
  const steps = editor.form.draft.steps;
  // A field can stand twice, for a list of members or a text with two mentions; a line says each thing once.
  const lines = new Map(arrival.open.map((gap) => [`${gap.field} ${gap.name ?? ""}`, gap]));
  return (
    <Notice tone="warning" title={texts.origin[arrival.origin]} testId="workflow-gaps">
      <p>{texts.gaps.intro}</p>
      <ul aria-label={texts.gaps.list} className="mt-2 flex list-disc flex-col gap-1 ps-4">
        {[...lines].map(([key, gap]) => (
          <li key={key} data-testid="workflow-gap" data-field={gap.field}>
            {gapLine(gap, steps, texts)}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

type Texts = ReturnType<typeof useMessages>["workflows"];

// What a place needs, with the name the original has there, if any.
function gapText(
  texts: { plain: (values: { step: string }) => string; named: (values: { step: string; name: string }) => string },
  step: string,
  name: string | null,
): string {
  return name === null ? texts.plain({ step }) : texts.named({ step, name });
}

// One place in a sentence: the step by its position, inside a step branch with that branch, and what it needs.
function gapLine(gap: Schema<"WorkflowGap">, steps: readonly WorkflowStep[], texts: Texts): string {
  const path = gapStep(gap.field);
  const found = path === null ? undefined : valueAt({ steps }, path);
  const id = typeof found === "object" && found !== null && "id" in found ? String(found.id) : null;
  const location = id === null ? null : locateStep(steps, id);
  const step =
    location === null
      ? texts.runs.stepRemoved
      : positionText(texts.runs.stepTitle, texts.runs.within, location, NO_WAYS);
  switch (gapKind(gap.field)) {
    case "channel":
      return gapText(texts.gaps.channel, step, gap.name);
    case "member":
      return gapText(texts.gaps.member, step, gap.name);
    case "address":
      return texts.gaps.address({ step });
    case "text":
      return gapText(texts.gaps.text, step, gap.name);
  }
}
