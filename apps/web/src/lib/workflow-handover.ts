import type { Schema } from "../types/schema.ts";

// What the creation of a workflow hands to the editor that opens on it next: where the draft came from, the places
// that still need a choice, and the secret the answer showed once (specification 3.25). Only in memory, until the
// editor takes it: a secret is kept nowhere else, and a reload forgets the rest, which publishing names anyway.
export interface Handover {
  origin: Schema<"WorkflowSource">["kind"];
  gaps: readonly Schema<"WorkflowGap">[];
  // The steps as the creation made them, where the places stand: the editor may load a newer record.
  steps: readonly Schema<"WorkflowStep">[];
  secret: string | null;
}

// One at a time: a creation whose editor never opened leaves nothing behind once the next one hands over.
let handed: { workflowId: string; handover: Handover } | null = null;

export function handOver(workflowId: string, handover: Handover): void {
  handed = { workflowId, handover };
}

// What was handed over for a workflow, null if nothing was; it stays until dropHandover or the next handOver.
export function peekHandover(workflowId: string): Handover | null {
  return handed?.workflowId === workflowId ? handed.handover : null;
}

export function dropHandover(workflowId: string): void {
  if (handed?.workflowId === workflowId) {
    handed = null;
  }
}
