import type { Schema } from "../types/schema.ts";

// What the editor of a workflow offers (specification 3.25). Each later part of the series adds its kind here, with its
// fields in the editor and its summary in `stepSummary`.
export const TRIGGER_KINDS: readonly Schema<"WorkflowTrigger">["kind"][] = [
  "manual",
  "message_posted",
  "reaction_added",
  "member_joined",
  "schedule",
];

// How often a schedule runs, and the days of a week as a weekly one names them, Monday first, as the server keeps them.
export const SCHEDULE_REPEATS: readonly Schema<"WorkflowTriggerSchedule">["repeat"][] = [
  "once",
  "daily",
  "weekly",
  "monthly",
];
export const WEEKDAYS: readonly Schema<"Weekday">[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

// The day of a monthly schedule that stands for the last day of every month.
export const LAST_DAY_OF_MONTH = -1;
export const STEP_TYPES: readonly Schema<"WorkflowStep">["type"][] = ["send_message"];

// Where a step that sends a message sends it, in the order the editor offers it.
export const DESTINATION_KINDS: readonly Schema<"WorkflowDestination">["kind"][] = [
  "run_channel",
  "thread",
  "channel",
  "variable",
  "member",
];

// The states of a run this client knows. The API carries the state as a string: later versions add states, and a state
// that is not here shows by its code.
export const RUN_STATES = ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] as const;

// The reasons of a failed run this client knows; another one shows like `error`.
export const RUN_FAILURES: readonly Schema<"WorkflowRunFailure">[] = [
  "bot_gone",
  "no_access",
  "archived",
  "mention_not_allowed",
  "recipient_gone",
  "thread_gone",
  "invalid",
  "error",
];

// Why a workflow or one of its activations starts no run; a reason that is not here shows as "does not run".
export const INACTIVE_REASONS: readonly Schema<"WorkflowInactiveReason">[] = [
  "draft",
  "failing",
  "bot_gone",
  "no_access",
  "archived",
];
