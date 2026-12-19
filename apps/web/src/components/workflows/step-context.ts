import type { FieldProblem, SummaryNames } from "@/lib/workflows";
import type { Schema, Space, WorkflowStep, WorkflowTrigger } from "@/types";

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
  // Changes the whole tree as it stands when the change happens: "Move to …" takes a step from one list into another.
  change: (edit: (steps: readonly WorkflowStep[]) => WorkflowStep[]) => void;
  // The step "Move to …" took into another list just now: the step branch that holds it opens, and the step, rendered
  // anew there, takes focus on its menu's button and clears this.
  moved: string | null;
  setMoved: (id: string | null) => void;
  // The places a draft from a file, a copy or a template still needs: a card that holds one opens with the editor.
  gaps: readonly Schema<"WorkflowGap">[];
}

// A step whose message somebody answers: with buttons, or with a form.
export type AnsweredStep = Extract<WorkflowStep, { type: "send_buttons" | "form" }>;
