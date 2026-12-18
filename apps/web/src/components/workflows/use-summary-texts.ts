import { type SummaryTexts, variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

// The words the summary of a step is built from, with `trigger.member` named by who it is for the trigger: the editor's
// cards and the steps of a run in the history say the same.
export function useSummaryTexts(trigger: WorkflowTrigger["kind"]): SummaryTexts {
  const editor = useMessages().workflows.editor;
  return {
    webRequest: editor.webRequestSummary,
    sendMessage: editor.summary,
    sendButtons: editor.summaryButtons,
    other: editor.summaryOther,
    variables: variableLabels(trigger, editor.variables, editor.triggerMember, editor.triggerTime),
    stepVariables: editor.stepVariables,
  };
}
