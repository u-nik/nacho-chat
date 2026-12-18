import { variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

// The names the editor gives the variables of a trigger, in "Insert variable", the destinations, who may choose, whom to
// add and the comparisons: `trigger.member` by who it is for the trigger, `trigger.time` by what it is for a schedule,
// the planned time of the run. One place, so that no field of the editor names them otherwise.
export function useVariableNames(kind: WorkflowTrigger["kind"]): Readonly<Record<string, string>> {
  const editor = useMessages().workflows.editor;
  return variableLabels(kind, editor.variableNames, editor.triggerMemberNames, editor.triggerTimeNames);
}
