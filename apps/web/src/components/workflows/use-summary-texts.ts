import { type SummaryTexts, variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

// The words the summary of a step is built from, with `trigger.member` named by who it is for the trigger and a variable
// a call hands over by its key: the editor's cards and the steps of a run in the history say the same.
export function useSummaryTexts(trigger: WorkflowTrigger): SummaryTexts {
  const { editor, form } = useMessages().workflows;
  return {
    webRequest: editor.webRequestSummary,
    sendMessage: editor.summary,
    sendButtons: editor.summaryButtons,
    form: editor.summaryForm,
    formStart: editor.summaryFormStart,
    formStartUntitled: editor.summaryFormStartUntitled,
    other: editor.summaryOther,
    unknownStep: form.unknownStep,
    variables: variableLabels(trigger, editor.variables, editor.triggerMember, editor.triggerTime, editor.dataVariable),
    stepVariables: editor.stepVariables,
  };
}
