import { LIMITS } from "../constants/limits.ts";
import { IDENTITY_COMPARISONS, TEXT_COMPARISONS } from "../constants/workflows.ts";
import type { Schema } from "../types/schema.ts";
import type { FieldErrorCode } from "./api/errors.ts";
import { lengthOf, trimSpace } from "./text.ts";

// The comparisons of a step that goes on only if (specification 3.25), which the branches of a later part use as well:
// each compares a variable with a value the step names. The type of the variable decides which comparisons there are;
// the checks mirror the server's (`internal/workflows/conditions.go`) and are never stricter.

type Comparison = Schema<"WorkflowComparison">;
export type Operator = Comparison["operator"];

// The types of variable a comparison is made for. A time is compared with nothing.
export type ComparedType = "text" | "member" | "channel";

interface TypedVariable {
  name: string;
  type: string;
}

export function isCompared(type: string): type is ComparedType {
  return type === "text" || type === "member" || type === "channel";
}

// The comparisons a variable of this type has, in the order the editor offers them.
export function operatorsFor(type: ComparedType): readonly Operator[] {
  return type === "text" ? TEXT_COMPARISONS : IDENTITY_COMPARISONS;
}

// What a comparison compares the variable with: a text, the member or the channel the step names, or nothing.
export type ComparedWith = "text" | "member" | "channel" | "nothing";

export function comparedWith(operator: Operator, type: ComparedType | null): ComparedWith {
  switch (operator) {
    case "is_empty":
    case "is_not_empty":
      return "nothing";
    case "is":
    case "is_not":
      return type === "channel" ? "channel" : "member";
    default:
      return "text";
  }
}

// The type of the variable a comparison names, where it is available and compared with something.
export function typeOf(name: string, available: readonly TypedVariable[]): ComparedType | null {
  const found = available.find((variable) => variable.name === name);
  return found !== undefined && isCompared(found.type) ? found.type : null;
}

// The comparison with the parts it takes and nothing else, as the server stores it.
function trimmed(comparison: Comparison, type: ComparedType | null): Comparison {
  const { variable, operator } = comparison;
  switch (comparedWith(operator, type)) {
    case "text":
      return comparison.value === undefined ? { variable, operator } : { variable, operator, value: comparison.value };
    case "member":
      return comparison.memberId === undefined
        ? { variable, operator }
        : { variable, operator, memberId: comparison.memberId };
    case "channel":
      return comparison.conversationId === undefined
        ? { variable, operator }
        : { variable, operator, conversationId: comparison.conversationId };
    case "nothing":
      return { variable, operator };
  }
}

// Another variable: a comparison its type has stays, with what it compares with as far as that still fits; otherwise
// the first comparison of the type, with nothing to compare with yet.
export function withVariable(comparison: Comparison, name: string, available: readonly TypedVariable[]): Comparison {
  const before = typeOf(comparison.variable, available);
  const type = typeOf(name, available);
  if (type === null) {
    return { variable: name, operator: comparison.operator };
  }
  if (operatorsFor(type).includes(comparison.operator) && before === type) {
    return { ...comparison, variable: name };
  }
  const operator = operatorsFor(type).includes(comparison.operator)
    ? comparison.operator
    : (operatorsFor(type)[0] ?? "equals");
  return { variable: name, operator };
}

// Another comparison keeps what it compares with only where that is the same kind of thing.
export function withOperator(
  comparison: Comparison,
  operator: Operator,
  available: readonly TypedVariable[],
): Comparison {
  return trimmed({ ...comparison, operator }, typeOf(comparison.variable, available));
}

// A new comparison: of the first variable available at the step that is compared with something, with the first
// comparison of its type.
export function newComparison(available: readonly TypedVariable[]): Comparison {
  const first = available.find((variable) => isCompared(variable.type));
  if (first === undefined || !isCompared(first.type)) {
    return { variable: "", operator: "equals" };
  }
  return { variable: first.name, operator: operatorsFor(first.type)[0] ?? "equals" };
}

// What the server would refuse of a comparison without its database. A draft may leave out the variable and what it
// compares with, and name a variable that is not available; a published workflow needs a variable available at the
// step, a comparison its type has, and a text of 1 to `comparisonValueLength` characters, a member or a channel.
export function comparisonProblems(
  comparison: Comparison,
  path: string,
  available: readonly TypedVariable[],
  complete: boolean,
  add: (field: string, code: FieldErrorCode) => void,
): void {
  const type = typeOf(comparison.variable, available);
  if (comparison.variable === "") {
    if (complete) {
      add(`${path}.variable`, "required");
    }
  } else if (complete && type === null) {
    add(`${path}.variable`, "invalid");
  }
  if (![...TEXT_COMPARISONS, ...IDENTITY_COMPARISONS].includes(comparison.operator)) {
    add(`${path}.operator`, "invalid");
    return;
  }
  if (complete && type !== null && !operatorsFor(type).includes(comparison.operator)) {
    add(`${path}.operator`, "invalid");
  }
  const wantsText = comparedWith(comparison.operator, type) === "text";
  // Which of a member and a channel it takes, its variable says; in a draft that may say nothing yet.
  const identity = IDENTITY_COMPARISONS.includes(comparison.operator);
  const wantsMember = identity && (type === "member" || (type === null && comparison.conversationId === undefined));
  const wantsChannel = identity && (type === "channel" || (type === null && !wantsMember));
  const value = trimSpace(comparison.value ?? "");
  const known = complete && type !== null;
  if (comparison.value !== undefined && comparison.value !== "" && !wantsText) {
    add(`${path}.value`, "not_allowed");
  } else if (wantsText && lengthOf(value) > LIMITS.comparisonValueLength) {
    add(`${path}.value`, "too_long");
  } else if (wantsText && complete && value === "") {
    add(`${path}.value`, "required");
  }
  if (comparison.memberId !== undefined && !wantsMember) {
    add(`${path}.memberId`, "not_allowed");
  } else if (wantsMember && known && comparison.memberId === undefined) {
    add(`${path}.memberId`, "required");
  }
  if (comparison.conversationId !== undefined && !wantsChannel) {
    add(`${path}.conversationId`, "not_allowed");
  } else if (wantsChannel && known && comparison.conversationId === undefined) {
    add(`${path}.conversationId`, "required");
  }
}
