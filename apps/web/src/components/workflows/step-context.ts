import type { FieldProblem, SummaryNames } from "@/lib/workflows";
import type { Space, WorkflowStep, WorkflowTrigger } from "@/types";

// What every step of the editor needs, wherever in the tree it stands.
export interface StepContext {
  space: Space;
  trigger: WorkflowTrigger;
  // The whole tree: which variables a step has depends on the steps before it.
  root: readonly WorkflowStep[];
  problems: readonly FieldProblem[];
  names: SummaryNames;
  // Steps in the whole tree, against the limit.
  total: number;
  // Whether the workflow may address everybody: `@channel` in a step's text then stands for it.
  mentionChannel: boolean;
}

// A step whose message somebody answers: with buttons, or with a form.
export type AnsweredStep = Extract<WorkflowStep, { type: "send_buttons" | "form" }>;
