import { NAME_MAX_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";

type Member = components["schemas"]["Member"];

// Der Name eines Mitglieds, wie er angezeigt wird; bei einem gelöschten Account ist er leer, dann steht der Ersatztext.
export function memberLabel(member: Pick<Member, "name">, fallback: string): string {
  return member.name === "" ? fallback : member.name;
}

// Was eine Suche nach Mitgliedern beim Server fragt: höchstens so viele Zeichen, wie ein Name haben kann (mehr nimmt der Server nicht an). Ein längerer Text, etwa ein eingefügter Absatz, fände ohnehin niemanden.
export function nameQuery(text: string): string {
  return Array.from(text.trim()).slice(0, NAME_MAX_LENGTH).join("");
}
