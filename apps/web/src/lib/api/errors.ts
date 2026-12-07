import { ERROR_CODES, type ErrorCode } from "./error-codes.ts";
import type { components } from "./schema";

// Fehler, die im Browser entstehen, bevor oder ohne dass der Server antwortet.
export const CLIENT_ERROR_CODES = ["network", "timeout", "unknown"] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];
export type KnownErrorCode = ErrorCode | ClientErrorCode;

export type FieldError = components["schemas"]["FieldError"];
export type ErrorTone = "info" | "warning" | "error";

interface ErrorPolicy {
  tone: ErrorTone;
  // Wiederholbar heißt: Derselbe Aufruf kann ohne Zutun der Person gelingen.
  retryable: boolean;
}

// Ein Code ohne Eintrag lässt `typecheck` scheitern; die Titel stehen unter `errors` in den Textkatalogen.
export const ERROR_POLICIES: Record<KnownErrorCode, ErrorPolicy> = {
  channel_name_taken: { tone: "warning", retryable: false },
  conversation_archived: { tone: "warning", retryable: false },
  default_channel: { tone: "warning", retryable: false },
  file_not_released: { tone: "warning", retryable: false },
  forbidden: { tone: "warning", retryable: false },
  internal: { tone: "error", retryable: true },
  invalid_request: { tone: "error", retryable: false },
  invitation_gone: { tone: "warning", retryable: false },
  invitation_not_for_you: { tone: "warning", retryable: false },
  last_owner: { tone: "warning", retryable: false },
  limit_reached: { tone: "warning", retryable: false },
  main_channel: { tone: "warning", retryable: false },
  member_deactivated: { tone: "warning", retryable: false },
  name_required: { tone: "warning", retryable: false },
  not_found: { tone: "warning", retryable: false },
  origin_rejected: { tone: "error", retryable: false },
  precondition_failed: { tone: "warning", retryable: false },
  precondition_required: { tone: "error", retryable: false },
  // Die Bremse gibt nach Sekunden wieder frei: Ein Abruf darf es nach seiner Pause noch einmal versuchen.
  rate_limited: { tone: "warning", retryable: true },
  slug_taken: { tone: "warning", retryable: false },
  unauthenticated: { tone: "info", retryable: false },
  unknown_command: { tone: "warning", retryable: false },
  upload_incomplete: { tone: "warning", retryable: false },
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
  // 0, wenn keine Antwort des Servers vorliegt.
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

// Ein unbekannter Code oder ein fremder Körper (Fehlerseite eines Proxys) wird zu `unknown`, nie zu einem geratenen Code.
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

// Die Referenz, unter der der Server den Fehler kennt; leer, wenn er nicht geantwortet hat.
export function requestIdOf(error: unknown): string {
  return asApiError(error).requestId;
}

// Was an einem Feld nicht stimmt (Schema `FieldError`); `invalid_request` nennt die Felder in `fields`.
export const FIELD_ERROR_CODES = ["required", "too_short", "too_long", "invalid", "reserved", "not_allowed"] as const;
export type FieldErrorCode = (typeof FIELD_ERROR_CODES)[number];

const KNOWN_FIELD_CODES: ReadonlySet<string> = new Set(FIELD_ERROR_CODES);

function isFieldErrorCode(code: string): code is FieldErrorCode {
  return KNOWN_FIELD_CODES.has(code);
}

// Der Fehler des Servers zu einem Feld; einen unbekannten Code behandelt der Client wie `invalid`.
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

// Wahr, wenn der Server Felder nennt, die das Formular nicht zeigt: Dann gehört der Fehler über das ganze Formular.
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
  // Leer, wenn der Server nicht geantwortet hat.
  requestId: string;
}

// Texte, die an einer Stelle genauer sind als der allgemeine Titel eines Codes.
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
