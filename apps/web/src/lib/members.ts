import type { components } from "./api/schema";

type Member = components["schemas"]["Member"];

// Der Name eines Mitglieds, wie er angezeigt wird; bei einem gelöschten Account ist er leer, dann steht der Ersatztext.
export function memberLabel(member: Pick<Member, "name">, fallback: string): string {
  return member.name === "" ? fallback : member.name;
}
