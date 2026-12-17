import type { SummaryTexts } from "@/lib/workflows";
import type { Messages } from "@/messages";

// The words the summary of a step is built from, in the person's language.
export function summaryTexts(messages: Messages): SummaryTexts {
  const editor = messages.workflows.editor;
  return {
    sendMessage: editor.summary,
    sendButtons: editor.summaryButtons,
    form: editor.summaryForm,
    formStart: editor.summaryFormStart,
    formStartUntitled: editor.summaryFormStartUntitled,
    variables: editor.variables,
    stepVariables: editor.stepVariables,
  };
}
