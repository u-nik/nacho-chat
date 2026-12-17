import type { Schema } from "../types/schema.ts";

// What the editor of a workflow offers (specification 3.25). Each later part of the series adds its kind here, with its
// fields in the editor and its summary in `stepSummary`.
export const TRIGGER_KINDS: readonly Schema<"WorkflowTrigger">["kind"][] = [
  "manual",
  "message_posted",
  "reaction_added",
  "member_joined",
];
export const STEP_TYPES: readonly Schema<"WorkflowStep">["type"][] = ["send_message", "send_buttons", "web_request"];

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
export const RUN_STATES = ["queued", "running", "waiting", "succeeded", "failed", "cancelled", "expired"] as const;

// The reasons of a failed run this client knows; another one shows like `error`.
export const RUN_FAILURES: readonly Schema<"WorkflowRunFailure">[] = [
  "bot_gone",
  "no_access",
  "archived",
  "mention_not_allowed",
  "recipient_gone",
  "thread_gone",
  "invalid",
  "request_failed",
  "error",
];

// Why a workflow or one of its activations starts no run; a reason that is not here shows as "does not run".
export const INACTIVE_REASONS: readonly Schema<"WorkflowInactiveReason">[] = [
  "draft",
  "failing",
  "bot_gone",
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
