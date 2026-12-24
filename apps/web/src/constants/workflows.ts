import type { Schema } from "../types/schema.ts";

// What the editor of a workflow offers (specification 3.25). Each later part of the series adds its kind here, with its
// fields in the editor and its summary in `stepSummary`.
export const TRIGGER_KINDS: readonly Schema<"WorkflowTrigger">["kind"][] = [
  "manual",
  "message_posted",
  "reaction_added",
  "member_joined",
  "webhook",
  "schedule",
];

// The types of a variable that a call of the trigger `webhook` hands over, in the order the editor offers them.
export const TRIGGER_VARIABLE_TYPES: readonly Schema<"WorkflowTriggerVariableType">[] = [
  "text",
  "member",
  "member_email",
  "channel",
];
export const STEP_TYPES: readonly Schema<"WorkflowStep">["type"][] = [
  "send_message",
  "send_buttons",
  "form",
  "delay",
  "condition",
  "add_reaction",
  "add_to_channel",
  "web_request",
  "branch",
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

// When a view of workflows loads again for a next run it shows (scheduleRefresh): this long after it, so that its job
// has run; this often while it is late; and at most this far ahead, which a timer can wait.
export const SCHEDULE_REFRESH_AFTER_MS = 5_000;
export const SCHEDULE_LATE_REFRESH_MS = 30_000;
export const SCHEDULE_REFRESH_MAX_MS = 86_400_000;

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
export const RUN_STATES = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "stopped",
] as const;

// The reasons of a failed run this client knows; another one shows like `error`.
export const RUN_FAILURES: readonly Schema<"WorkflowRunFailure">[] = [
  "bot_gone",
  "no_access",
  "archived",
  "mention_not_allowed",
  "recipient_gone",
  "thread_gone",
  "message_gone",
  "invalid_input",
  "invalid",
  "limit_exceeded",
  "request_failed",
  "error",
];

// Why a workflow or one of its activations starts no run; a reason that is not here shows as "does not run".
export const INACTIVE_REASONS: readonly Schema<"WorkflowInactiveReason">[] = [
  "draft",
  "failing",
  "bot_gone",
  "newer_version",
  "integrations_off",
  "no_access",
  "archived",
];

// The looks of a button in a message, in the order the editor offers them.
export const BUTTON_STYLES: readonly Schema<"ButtonStyle">[] = ["plain", "primary", "danger"];

// Who may choose a button of a step, in the order the editor offers it.
export const CHOOSER_KINDS: readonly Schema<"WorkflowChoosers">["kind"][] = ["everyone", "starter", "members"];

// How long the buttons of a step stay open, in hours, as the editor offers it: an hour, a day, three days, a week (the
// server's default), two weeks and 30 days.
export const BUTTON_EXPIRY_HOURS: readonly number[] = [1, 24, 72, 168, 336, 720];

// The units of a step that waits, in the order the editor offers them, with how many minutes one of each is.
export const DELAY_UNITS: readonly NonNullable<Schema<"WorkflowStepDelay">["unit"]>[] = ["minutes", "hours", "days"];
export const DELAY_UNIT_MINUTES: Readonly<Record<NonNullable<Schema<"WorkflowStepDelay">["unit"]>, number>> = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
};

// The comparisons of a step that goes on only if, by the type of the variable, in the order the editor offers them: a
// text, without regard to case, and a member or a channel by who or which it is. A time is compared with nothing.
export const TEXT_COMPARISONS: readonly Schema<"WorkflowComparison">["operator"][] = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "is_empty",
  "is_not_empty",
];
export const IDENTITY_COMPARISONS: readonly Schema<"WorkflowComparison">["operator"][] = ["is", "is_not"];
