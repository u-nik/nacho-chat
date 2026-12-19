import { variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

// The names the editor gives the variables of a trigger, in "Insert variable", the destinations, who may choose, whom to
// add and the comparisons: `trigger.member` by who it is for the trigger, `trigger.time` by what it is for a schedule,
// the planned time of the run, and a variable a call of the trigger `webhook` hands over by its key. One place, so that
// no field of the editor names them otherwise.
export function useVariableNames(trigger: WorkflowTrigger): Readonly<Record<string, string>> {
  const editor = useMessages().workflows.editor;
  return variableLabels(
    trigger,
    editor.variableNames,
    editor.triggerMemberNames,
    editor.triggerTimeNames,
    editor.dataVariableName,
  );
}
