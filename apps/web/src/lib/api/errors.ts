import { ERROR_CODES, type ErrorCode } from "./error-codes.ts";
import type { components } from "./schema";

// Errors that arise in the browser, before the server answers or without it answering.
export const CLIENT_ERROR_CODES = ["network", "timeout", "unknown"] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];
export type KnownErrorCode = ErrorCode | ClientErrorCode;

export type FieldError = components["schemas"]["FieldError"];
export type ErrorTone = "info" | "warning" | "error";

interface ErrorPolicy {
  tone: ErrorTone;
  // Retryable means: the same call can succeed without the person doing anything.
  retryable: boolean;
}

// A code without an entry makes `typecheck` fail; the titles are under `errors` in the text catalogs.
export const ERROR_POLICIES: Record<KnownErrorCode, ErrorPolicy> = {
  // The time to take an acknowledgement back is over: the button says so once the message has reloaded.
  acknowledgement_final: { tone: "warning", retryable: false },
  // The message was sent by an older page or asks for nothing: the button is not offered then.
  acknowledgement_not_requested: { tone: "warning", retryable: false },
  // Somebody chose first, or the buttons expired or closed: the message shows how they ended once it has reloaded.
  action_closed: { tone: "warning", retryable: false },
  // The call ended before the person got in; the conversation offers a new one.
  call_ended: { tone: "info", retryable: false },
  // The call holds as many people as the installation allows; somebody has to leave first.
  call_full: { tone: "warning", retryable: false },
  // The installation runs no media server; the button is not offered then, an old page may still have it.
  calls_off: { tone: "warning", retryable: false },
  channel_has_guests: { tone: "warning", retryable: false },
  channel_has_members: { tone: "warning", retryable: false },
  // The captcha of the registration is missing, wrong, expired or used: the page solves a new one.
  captcha_failed: { tone: "warning", retryable: false },
  // The address of an event subscription did not answer the challenge; trying again is the person's choice.
  challenge_failed: { tone: "warning", retryable: false },
  channel_name_taken: { tone: "warning", retryable: false },
  channel_shared: { tone: "warning", retryable: false },
  // The system behind a custom command did not answer in time or not usably; running it again is the person's choice.
  command_failed: { tone: "warning", retryable: false },
  command_name_taken: { tone: "warning", retryable: false },
  conversation_archived: { tone: "warning", retryable: false },
  default_channel: { tone: "warning", retryable: false },
  domain_taken: { tone: "warning", retryable: false },
  file_not_released: { tone: "warning", retryable: false },
  forbidden: { tone: "warning", retryable: false },
  group_handle_taken: { tone: "warning", retryable: false },
  role_name_taken: { tone: "warning", retryable: false },
  emoji_name_taken: { tone: "warning", retryable: false },
  // Another tab or another owner took the import a step further; the page shows its state once it has reloaded.
  import_moved_on: { tone: "warning", retryable: false },
  import_running: { tone: "warning", retryable: false },
  // Only a bot's token gets it; the web client signs in with a session.
  insufficient_scope: { tone: "error", retryable: false },
  integrations_off: { tone: "warning", retryable: false },
  internal: { tone: "error", retryable: true },
  // Address, password, code or passkey did not sign anybody in; the form says so.
  invalid_credentials: { tone: "warning", retryable: false },
  invalid_request: { tone: "error", retryable: false },
  invitation_gone: { tone: "warning", retryable: false },
  invitation_not_for_you: { tone: "warning", retryable: false },
  last_owner: { tone: "warning", retryable: false },
  limit_reached: { tone: "warning", retryable: false },
  // A link from an email that is used, expired or unknown: the page offers to ask for a new one.
  link_invalid: { tone: "warning", retryable: false },
  // The link of a sign-in through a provider, opened in another browser than the one that began it: the account signs in
  // there first.
  link_other_browser: { tone: "warning", retryable: false },
  // Unlinking a provider would leave the account without a way to sign in.
  last_way_in: { tone: "warning", retryable: false },
  main_channel: { tone: "warning", retryable: false },
  member_deactivated: { tone: "warning", retryable: false },
  member_of_other_space: { tone: "warning", retryable: false },
  membership_ended: { tone: "warning", retryable: false },
  message_would_be_empty: { tone: "warning", retryable: false },
  name_required: { tone: "warning", retryable: false },
  not_found: { tone: "warning", retryable: false },
  origin_rejected: { tone: "error", retryable: false },
  // The person has read the self-deleting message for as long as they could.
  opening_ended: { tone: "info", retryable: false },
  // Only certain people may post in the channel, and the person is none of them.
  posting_restricted: { tone: "warning", retryable: false },
  precondition_failed: { tone: "warning", retryable: false },
  precondition_required: { tone: "error", retryable: false },
  // The rate limit releases again after seconds: a fetch may try again after its pause.
  rate_limited: { tone: "warning", retryable: true },
  // A change to the sign-in that needs a recent sign-in, where the account has no password to confirm it with.
  reauthentication_required: { tone: "info", retryable: false },
  // The step between password and second factor is over: the sign-in starts again.
  sign_in_expired: { tone: "info", retryable: false },
  slug_taken: { tone: "warning", retryable: false },
  // The final removal of a deleted Space has begun; the list shows it once it has reloaded.
  space_purge_started: { tone: "warning", retryable: false },
  // Deleted files still fill the storage of the Space; only their final removal, days later, makes room.
  storage_occupied: { tone: "warning", retryable: false },
  // The database broke off a statement that took too long: a moment later the call can succeed.
  temporarily_unavailable: { tone: "warning", retryable: true },
  unauthenticated: { tone: "info", retryable: false },
  unknown_command: { tone: "warning", retryable: false },
  upload_incomplete: { tone: "warning", retryable: false },
  webhook_revoked: { tone: "warning", retryable: false },
  workflow_bot_gone: { tone: "warning", retryable: false },
  workflow_draft: { tone: "warning", retryable: false },
  workflow_failing: { tone: "warning", retryable: false },
  workflow_newer_version: { tone: "warning", retryable: false },
  workflow_no_access: { tone: "warning", retryable: false },
  network: { tone: "warning", retryable: true },
  timeout: { tone: "warning", retryable: true },
  unknown: { tone: "error", retryable: false },
};

const KNOWN_CODES: ReadonlySet<string> = new Set([...ERROR_CODES, ...CLIENT_ERROR_CODES]);

function isKnownCode(code: unknown): code is KnownErrorCode {
  return typeof code === "string" && KNOWN_CODES.has(code);
}

interface ApiErrorInit {
  code: KnownErrorCode;
  message: string;
  status: number;
  requestId: string;
  fields: readonly FieldError[];
}

export class ApiError extends Error {
  readonly code: KnownErrorCode;
  // 0 if there is no response from the server.
  readonly status: number;
  readonly requestId: string;
  readonly fields: readonly FieldError[];

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.code = init.code;
    this.status = init.status;
    this.requestId = init.requestId;
    this.fields = init.fields;
  }
}

export function clientError(code: ClientErrorCode, message: string): ApiError {
  return new ApiError({ code, message, status: 0, requestId: "", fields: [] });
}

function readFields(value: unknown): FieldError[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (entry): entry is FieldError =>
      typeof entry === "object" && entry !== null && typeof entry.field === "string" && typeof entry.code === "string",
  );
}

// An unknown code or a foreign body (a proxy's error page) becomes `unknown`, never a guessed code.
export async function toApiError(response: Response): Promise<ApiError> {
  const requestId = response.headers.get("X-Request-Id") ?? "";
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (typeof body !== "object" || body === null) {
    return new ApiError({
      code: "unknown",
      message: `HTTP ${response.status}`,
      status: response.status,
      requestId,
      fields: [],
    });
  }
  const record = body as Record<string, unknown>;
  return new ApiError({
    code: isKnownCode(record.code) ? record.code : "unknown",
    message: typeof record.error === "string" ? record.error : `HTTP ${response.status}`,
    status: response.status,
    requestId: typeof record.requestId === "string" && record.requestId !== "" ? record.requestId : requestId,
    fields: readFields(record.fields),
  });
}

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : clientError("unknown", error instanceof Error ? error.message : String(error));
}

export function hasErrorCode(error: unknown, code: KnownErrorCode): boolean {
  return error instanceof ApiError && error.code === code;
}

export function errorCode(error: unknown): KnownErrorCode {
  return asApiError(error).code;
}

// The reference under which the server knows the error; empty if the server did not answer.
export function requestIdOf(error: unknown): string {
  return asApiError(error).requestId;
}

// What is wrong with a field (schema `FieldError`); `invalid_request` names the fields in `fields`.
export const FIELD_ERROR_CODES = ["required", "too_short", "too_long", "invalid", "reserved", "not_allowed"] as const;
export type FieldErrorCode = (typeof FIELD_ERROR_CODES)[number];

const KNOWN_FIELD_CODES: ReadonlySet<string> = new Set(FIELD_ERROR_CODES);

function isFieldErrorCode(code: string): code is FieldErrorCode {
  return KNOWN_FIELD_CODES.has(code);
}

// The server's error for a field; the client treats an unknown code like `invalid`.
export function fieldErrorCode(error: unknown, field: string): FieldErrorCode | null {
  if (!(error instanceof ApiError)) {
    return null;
  }
  const entry = error.fields.find((candidate) => candidate.field === field);
  if (entry === undefined) {
    return null;
  }
  return isFieldErrorCode(entry.code) ? entry.code : "invalid";
}

// Every field the server names, with its error; an unknown code counts as `invalid`, as for `fieldErrorCode`.
export function fieldErrors(error: unknown): { field: string; code: FieldErrorCode }[] {
  if (!(error instanceof ApiError)) {
    return [];
  }
  return error.fields.map((entry) => ({
    field: entry.field,
    code: isFieldErrorCode(entry.code) ? entry.code : "invalid",
  }));
}

// True if the server names fields that the form does not show: then the error belongs above the whole form.
export function hasOtherFieldErrors(error: unknown, shown: readonly string[]): boolean {
  return error instanceof ApiError && error.fields.some((entry) => !shown.includes(entry.field));
}

export function isRetryable(error: unknown): boolean {
  return ERROR_POLICIES[asApiError(error).code].retryable;
}

export interface ErrorDescription {
  code: KnownErrorCode;
  title: string;
  tone: ErrorTone;
  retryable: boolean;
  // Empty if the server did not answer.
  requestId: string;
}

// Texts that are more specific in one place than the general title of a code.
export type ErrorTexts = Partial<Record<KnownErrorCode, string>>;

export function describeError(
  error: unknown,
  titles: Record<KnownErrorCode, string>,
  overrides: ErrorTexts = {},
): ErrorDescription {
  const apiError = asApiError(error);
  const policy = ERROR_POLICIES[apiError.code];
  return {
    code: apiError.code,
    title: overrides[apiError.code] ?? titles[apiError.code],
    tone: policy.tone,
    retryable: policy.retryable,
    requestId: apiError.requestId,
  };
}
