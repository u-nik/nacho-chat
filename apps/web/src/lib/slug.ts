import { SLUG_MAX_LENGTH, SLUG_MIN_LENGTH } from "../constants/limits.ts";

// A DNS name as in the API contract: lowercase letters, digits, hyphen, not at the edges.
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const TRANSLITERATIONS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
// Characters that NFKD splits off from their base letter (accents).
const COMBINING_MARKS = /[̀-ͯ]/g;

export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => TRANSLITERATIONS[letter] ?? letter)
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
}

export type SlugProblem = "required" | "too_short" | "too_long" | "invalid";

// Only the server knows reserved and taken names.
export function slugProblem(slug: string): SlugProblem | null {
  if (slug === "") {
    return "required";
  }
  if (slug.length < SLUG_MIN_LENGTH) {
    return "too_short";
  }
  if (slug.length > SLUG_MAX_LENGTH) {
    return "too_long";
  }
  return SLUG_PATTERN.test(slug) ? null : "invalid";
}
