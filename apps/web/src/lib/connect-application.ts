import type { components } from "./api/schema";

// The pure rules of the page that asks whether an application may be connected (docs/specification.md 3.30, 5.3).

type RequestedSpace = components["schemas"]["ApplicationRequestSpace"];

// What the server says when it leads back to the page (apps/server/internal/auth/authorize.go). The first group ends
// the request; with the second, the page asks again.
export const CONNECT_ENDINGS = ["request", "application", "return_address", "expired"] as const;
export const CONNECT_PROBLEMS = [
  "unavailable",
  "wait",
  "account",
  "password",
  "password_required",
  "sign_in",
  "spaces",
  "limit",
] as const;
export type ConnectEnding = (typeof CONNECT_ENDINGS)[number];
export type ConnectProblem = (typeof CONNECT_PROBLEMS)[number];

// The Spaces to begin with: the ones chosen before the server led back here, as far as they are open. Without such a
// choice none, so that nobody lets an application in by leaving everything as it is; only a single open Space needs no
// choosing.
export function chosenAtFirst(spaces: readonly RequestedSpace[], before: string | undefined): string[] {
  const open = spaces.filter((space) => space.access === "open").map((space) => space.id);
  if (before === undefined) {
    return open.length === 1 ? open : [];
  }
  const kept = before.split(",");
  return open.filter((id) => kept.includes(id));
}

export function toggled(chosen: readonly string[], id: string): string[] {
  return chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id];
}

// The problems the page shows at the field they are about, or in a place of their own.
const AT_THEIR_PLACE: readonly ConnectProblem[] = ["account", "password", "password_required", "spaces"];

export function shownAtTheEnd(problem: ConnectProblem | undefined): problem is ConnectProblem {
  return problem !== undefined && !AT_THEIR_PLACE.includes(problem);
}

// What is missing before the decision can go out; the server checks the same again.
export function missing(
  chosen: readonly string[],
  confirmation: components["schemas"]["ApplicationRequest"]["confirmation"],
  password: string,
): { spaces: boolean; password: boolean } {
  return { spaces: chosen.length === 0, password: confirmation === "password" && password === "" };
}
