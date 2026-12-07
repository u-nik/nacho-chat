import { NAME_MAX_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";

type Member = components["schemas"]["Member"];

// A member's name as displayed; for a deleted account it is empty, and the fallback text appears instead.
export function memberLabel(member: Pick<Member, "name">, fallback: string): string {
  return member.name === "" ? fallback : member.name;
}

// What a member search asks the server: at most as many characters as a name can have (the server accepts no more). A
// longer text, such as a pasted paragraph, would not find anyone anyway.
export function nameQuery(text: string): string {
  return Array.from(text.trim()).slice(0, NAME_MAX_LENGTH).join("");
}
