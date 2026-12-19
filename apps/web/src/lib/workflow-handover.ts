import type { Schema } from "../types/schema.ts";

// What the creation of a workflow hands to the editor that opens on it next: where the draft came from, the places
// that still need a choice, and the secret the answer showed once (specification 3.25). Only in memory, until the
// editor takes it: a secret is kept nowhere else, and a reload forgets the rest, which publishing names anyway.
export interface Handover {
  origin: Schema<"WorkflowSource">["kind"];
  gaps: readonly Schema<"WorkflowGap">[];
  secret: string | null;
}

const handed = new Map<string, Handover>();

export function handOver(workflowId: string, handover: Handover): void {
  handed.set(workflowId, handover);
}

// What was handed over for a workflow, null if nothing was; it stays until dropHandover.
export function peekHandover(workflowId: string): Handover | null {
  return handed.get(workflowId) ?? null;
}

export function dropHandover(workflowId: string): void {
  handed.delete(workflowId);
}
