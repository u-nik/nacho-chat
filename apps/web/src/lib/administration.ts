import { LIMITS, NAME_MAX_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { lengthOf, storedText, trimSpace } from "./text.ts";

type PlatformSpace = components["schemas"]["PlatformSpace"];

// What keeps a Space from being used, as a platform admin sees it (docs/specification.md 3.37). Both can hold at once.
export type SpaceHold = "suspended" | "deleted" | "removing";

export function spaceHolds(space: Pick<PlatformSpace, "suspension" | "deletion">): SpaceHold[] {
  const holds: SpaceHold[] = [];
  if (space.suspension !== null) {
    holds.push("suspended");
  }
  if (space.deletion !== null) {
    holds.push(space.deletion.purgeStartedAt == null ? "deleted" : "removing");
  }
  return holds;
}

// What the list of Spaces is searched for; null for a text that no name or address can contain, about which the server
// is not asked.
export function platformSearch(input: string): string | null {
  const text = trimSpace(input);
  return lengthOf(text) > NAME_MAX_LENGTH ? null : text;
}

// The reason of a suspension, checked as the server does (apps/server/internal/spaces/platform.go).
export function suspensionReasonProblem(reason: string): "required" | "too_long" | null {
  const text = storedText(reason);
  if (text === "") {
    return "required";
  }
  return lengthOf(text) > LIMITS.suspensionReasonLength ? "too_long" : null;
}
