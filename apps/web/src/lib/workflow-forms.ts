import { LIMITS, STEP_KEY_MAX_LENGTH } from "../constants/limits.ts";
import type { Schema } from "../types/schema.ts";
import type { FieldErrorCode } from "./api/errors.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";

// Forms and answers (3.25), checked as apps/server/internal/chat/forms.go checks them and never stricter.

type Form = Schema<"Form">;
type FormField = Schema<"FormField">;
type FormFieldType = Schema<"FormFieldType">;

// The types of a field, in the order the editor offers them.
export const FORM_FIELD_TYPES: readonly FormFieldType[] = [
  "text",
  "long_text",
  "select",
  "checkbox",
  "date",
  "member",
  "channel",
];

// The variable beside the answers that names who filled in the form, `steps.<key>.member`: no field takes its key.
export const FORM_FILLER = "member";

// The label of the button that opens a form in a message, unless the step sets one; the server stores it as it is.
export const DEFAULT_FORM_BUTTON = "Open form";

// The answer of a checkbox.
export const ANSWER_YES = "yes";
export const ANSWER_NO = "no";

// How the key of a field is spelled, as the key of a step.
const FIELD_KEY = /^[a-z][a-z0-9_]*$/;
// What a line may not hold: the server refuses control characters in it (validate.Displayable refuses more).
const CONTROL = /\p{Cc}/u;
// A day as the server reads it.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DASHED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAIN_ID = /^[0-9a-f]{32}$/i;
const NIL_ID = "00000000-0000-0000-0000-000000000000";

export function isFieldKey(key: string): boolean {
  return FIELD_KEY.test(key) && key !== FORM_FILLER;
}

// An ID in every spelling uuid.Parse reads: with or without dashes, as a URN, or between two more characters.
function isId(value: string): boolean {
  if (value.length === 45 && value.slice(0, 9).toLowerCase() === "urn:uuid:") {
    return DASHED_ID.test(value.slice(9));
  }
  if (value.length === 38 && value.charCodeAt(0) < 0x80 && value.charCodeAt(37) < 0x80) {
    return DASHED_ID.test(value.slice(1, 37));
  }
  return DASHED_ID.test(value) || PLAIN_ID.test(value);
}

// What a field was answered with: a key such as `constructor` is no property the answers inherit.
export function answerOf(answers: Readonly<Record<string, string>>, key: string): string {
  return Object.hasOwn(answers, key) ? (answers[key] ?? "") : "";
}

type Add = (field: string, code: FieldErrorCode) => void;

// A value on one line, as the server checks it (validate.Line): without space around it.
function lineProblem(value: string, required: boolean, max: number): FieldErrorCode | null {
  const line = trimSpace(value);
  if (CONTROL.test(line)) {
    return "invalid";
  }
  if (line === "") {
    return required ? "required" : null;
  }
  return lengthOf(line) > max ? "too_long" : null;
}

// Text of several lines, as the server checks it (validate.Text).
function textProblem(value: string, required: boolean, max: number): FieldErrorCode | null {
  const text = storedText(value);
  if (/[\p{Cc}]/u.test(text.replace(/[\n\t]/g, ""))) {
    return "invalid";
  }
  if (text === "") {
    return required ? "required" : null;
  }
  return lengthOf(text) > max ? "too_long" : null;
}

function report(add: Add, field: string, code: FieldErrorCode | null): void {
  if (code !== null) {
    add(field, code);
  }
}

export interface FormParts {
  title: string;
  intro: string;
  fields: readonly FormField[];
}

// What the server would refuse of a form, by path behind `path`; `complete` adds what a form that is sent needs.
export function formProblems(form: FormParts, path: string, complete: boolean, add: Add): void {
  report(add, `${path}.title`, lineProblem(form.title, complete, LIMITS.formTitleLength));
  report(add, `${path}.intro`, textProblem(form.intro, false, LIMITS.formIntroLength));
  let fields = form.fields;
  if (fields.length > LIMITS.formFields) {
    add(`${path}.fields`, "too_long");
    fields = fields.slice(0, LIMITS.formFields);
  } else if (fields.length === 0 && complete) {
    add(`${path}.fields`, "required");
  }
  const keys = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const at = `${path}.fields[${index}]`;
    if (field.key === "") {
      if (complete) {
        add(`${at}.key`, "required");
      }
    } else if (lengthOf(field.key) > STEP_KEY_MAX_LENGTH) {
      add(`${at}.key`, "too_long");
    } else if (!isFieldKey(field.key) || keys.has(field.key)) {
      add(`${at}.key`, "invalid");
    }
    if (field.key !== "") {
      keys.add(field.key);
    }
    report(add, `${at}.label`, lineProblem(field.label, complete, LIMITS.formLabelLength));
    report(add, `${at}.hint`, lineProblem(field.hint ?? "", false, LIMITS.formHintLength));
    if (!FORM_FIELD_TYPES.includes(field.type)) {
      add(`${at}.type`, "invalid");
    }
    const options = field.options ?? [];
    if (field.type !== "select") {
      if (options.length > 0) {
        add(`${at}.options`, "not_allowed");
      }
      continue;
    }
    optionProblems(options, `${at}.options`, complete, add);
  }
}

// The options of a select: each on one line and once.
function optionProblems(given: readonly string[], path: string, complete: boolean, add: Add): void {
  let options = given;
  if (options.length > LIMITS.formOptionsMax) {
    add(path, "too_long");
    options = options.slice(0, LIMITS.formOptionsMax);
  } else if (options.length === 0 && complete) {
    add(path, "required");
  } else if (options.length < LIMITS.formOptionsMin && complete) {
    add(path, "too_short");
  }
  for (const [index, option] of options.entries()) {
    const at = `${path}[${index}]`;
    const problem = lineProblem(option, complete, LIMITS.formOptionLength);
    report(add, at, problem);
    if (problem === null && repeatsOption(options, index)) {
      add(at, "invalid");
    }
  }
}

// Whether an option repeats an earlier one of its list, as the server compares them: trimmed.
export function repeatsOption(options: readonly string[], index: number): boolean {
  const line = trimSpace(options[index] ?? "");
  return line !== "" && options.slice(0, index).some((earlier) => trimSpace(earlier) === line);
}

export function isRequired(field: Pick<FormField, "required">): boolean {
  return field.required === true;
}

// Whether a day is written as the server reads it and exists: `2026-12-24`.
export function isDay(value: string): boolean {
  const match = DAY.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Not Date.UTC: it takes the years 0 to 99 for 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// What the server would refuse of the answers, by `answers.<key>`, except who and what the person may see.
export function answerProblems(
  form: Form,
  given: Readonly<Record<string, string>>,
): { field: string; code: FieldErrorCode }[] {
  const problems: { field: string; code: FieldErrorCode }[] = [];
  const add: Add = (field, code) => problems.push({ field, code });
  if (Object.keys(given).some((key) => !form.fields.some((field) => field.key === key))) {
    add("answers", "invalid");
  }
  for (const field of form.fields) {
    const path = `answers.${field.key}`;
    const value = answerOf(given, field.key);
    const required = isRequired(field);
    const empty = trimSpace(value) === "";
    if (empty && required) {
      add(path, "required");
      continue;
    }
    switch (field.type) {
      case "text":
        report(add, path, lineProblem(value, required, LIMITS.formTextLength));
        break;
      case "long_text":
        report(add, path, textProblem(value, required, LIMITS.formLongTextLength));
        break;
      case "select":
        if (!empty && !(field.options ?? []).includes(trimSpace(value))) {
          add(path, "invalid");
        }
        break;
      case "checkbox":
        if (value === ANSWER_YES) {
          break;
        }
        if (value === "" || value === ANSWER_NO) {
          // A required checkbox must be ticked.
          if (required) {
            add(path, "required");
          }
          break;
        }
        add(path, "invalid");
        break;
      case "date":
        if (!empty && !isDay(value)) {
          add(path, "invalid");
        }
        break;
      case "member":
      case "channel":
        if (!empty && (!isId(value) || value === NIL_ID)) {
          add(path, "invalid");
        }
        break;
      default:
        // A field a later version added: nobody answers it here.
        add(path, "invalid");
    }
  }
  return problems;
}

// The answers before anybody typed: every field empty, a checkbox not ticked.
export function emptyAnswers(form: Form): Record<string, string> {
  return Object.fromEntries(form.fields.map((field) => [field.key, field.type === "checkbox" ? ANSWER_NO : ""]));
}

// Whether the person has answered anything: closing the dialog then asks first.
export function answersChanged(form: Form, answers: Readonly<Record<string, string>>): boolean {
  const empty = emptyAnswers(form);
  return form.fields.some((field) => answerOf(answers, field.key) !== answerOf(empty, field.key));
}

// The answers as the request carries them: the fields left empty stay out.
export function answersBody(form: Form, answers: Readonly<Record<string, string>>): Record<string, string> {
  const body: Record<string, string> = {};
  for (const field of form.fields) {
    const value = answerOf(answers, field.key);
    if (field.type === "checkbox" ? value === ANSWER_YES : trimSpace(value) !== "") {
      body[field.key] = value;
    }
  }
  return body;
}

// The key a new field proposes: `answer`, or with the next free number behind it.
export function proposedFieldKey(fields: readonly Pick<FormField, "key">[]): string {
  const taken = new Set(fields.map((field) => field.key));
  if (!taken.has("answer")) {
    return "answer";
  }
  let number = 2;
  while (taken.has(`answer_${number}`)) {
    number += 1;
  }
  return `answer_${number}`;
}

// Another type keeps what still fits: options only for a select, which starts with two to name.
export function withFieldType(field: FormField, type: FormFieldType): FormField {
  if (type === field.type) {
    return field;
  }
  if (type === "select") {
    return {
      ...field,
      type,
      options: field.options !== undefined && field.options.length > 0 ? field.options : ["", ""],
    };
  }
  const { options: _, ...rest } = field;
  return { ...rest, type };
}
