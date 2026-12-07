import { LIMITS } from "../constants/limits.ts";
import { lengthOf, trimSpace } from "./text.ts";

// Die Suche, wie sie in der Adresse steht: wonach, und worauf eingeengt. `in` ist eine Konversation, `by` ein Mitglied als Verfasser; `since` und `until` sind Tage (JJJJ-MM-TT) im Kalender der Person, beide eingeschlossen.
export interface SearchAddress {
  q?: string | undefined;
  in?: string | undefined;
  by?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
  files?: true | undefined;
}

// Eine Adresse, wie ein Formular sie nennt: Ein leerer Wert und ein nicht gesetzter Haken heißen „nicht eingeengt“.
export type SearchAddressDraft = Omit<SearchAddress, "files"> & { files?: boolean | undefined };

// Was der Server dazu gefragt wird (GET …/messages).
export interface SearchRequest {
  query: string;
  conversationId?: string;
  authorId?: string;
  since?: string;
  until?: string;
  hasFile?: true;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// Ein Jahr davor steht nur da, solange jemand die Jahreszahl noch tippt: Auf dem Weg zu 2026 meldet das Datumsfeld die Jahre 2, 20 und 202.
const FIRST_YEAR = 1000;

// Der Beginn eines Tages im Kalender der Person, um `plusDays` Tage verschoben; null, wenn es den Tag nicht gibt.
export function dayStart(day: string, plusDays = 0): Date | null {
  const match = DAY.exec(day);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const date = Number(match[3]);
  // Der 31. Februar wäre der 3. März, das Jahr 50 das Jahr 1950: kein Tag, den jemand gemeint hat.
  const meant = new Date(year, month, date);
  if (year < FIRST_YEAR || meant.getFullYear() !== year || meant.getMonth() !== month || meant.getDate() !== date) {
    return null;
  }
  return new Date(year, month, date + plusDays);
}

// Ob ein Datumsfeld einen Tag meldet, der in die Suche geht: einen, den es gibt, oder keinen mehr (leer hebt die Grenze auf). Alles andere ist eine Eingabe auf halbem Weg und bleibt im Feld.
export function isEnteredDay(value: string): boolean {
  return value === "" || dayStart(value) !== null;
}

// Ob sich nach dem Text suchen lässt; leer ist kein Fehler, sondern noch keine Suche.
export function queryProblem(query: string): "too_long" | null {
  return lengthOf(trimSpace(query)) > LIMITS.searchQueryLength ? "too_long" : null;
}

// Die Anfrage zu einer Adresse; null, solange dort nichts steht, wonach sich suchen ließe. Ein Tag, den es nicht gibt, engt nicht ein.
export function searchRequest(address: SearchAddress): SearchRequest | null {
  const query = trimSpace(address.q ?? "");
  if (query === "" || queryProblem(query) !== null) {
    return null;
  }
  const since = address.since === undefined ? null : dayStart(address.since);
  // „Bis“ schließt den genannten Tag ein: Die Grenze ist der Beginn des nächsten.
  const until = address.until === undefined ? null : dayStart(address.until, 1);
  return {
    query,
    ...(address.in === undefined ? {} : { conversationId: address.in }),
    ...(address.by === undefined ? {} : { authorId: address.by }),
    ...(since === null ? {} : { since: since.toISOString() }),
    ...(until === null ? {} : { until: until.toISOString() }),
    ...(address.files === true ? { hasFile: true as const } : {}),
  };
}

// Die Adresse ohne das, was nichts sagt: So steht dort nur, was die Suche einengt.
export function searchAddress(address: SearchAddressDraft): SearchAddress {
  const q = trimSpace(address.q ?? "");
  return {
    ...(q === "" ? {} : { q }),
    ...(address.in === undefined || address.in === "" ? {} : { in: address.in }),
    ...(address.by === undefined || address.by === "" ? {} : { by: address.by }),
    ...(address.since === undefined || dayStart(address.since) === null ? {} : { since: address.since }),
    ...(address.until === undefined || dayStart(address.until) === null ? {} : { until: address.until }),
    ...(address.files === true ? { files: true as const } : {}),
  };
}

// Wie viele Filter eine Adresse setzt.
export function filterCount(address: SearchAddress): number {
  const { q: _q, ...filters } = searchAddress(address);
  return Object.keys(filters).length;
}

const SPECIAL = /[.*+?^${}()|[\]\\]/g;

// Das Muster zu den Wörtern, die zur Suche gepasst haben (SearchResult.matches): jedes als ganzes Wort, ohne Unterschied zwischen Groß- und Kleinschreibung. null, wenn es nichts hervorzuheben gibt.
export function matchPattern(words: readonly string[]): RegExp | null {
  const wanted = words.filter((word) => word !== "").sort((a, b) => b.length - a.length);
  if (wanted.length === 0) {
    return null;
  }
  const either = wanted.map((word) => word.replace(SPECIAL, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${either})(?![\\p{L}\\p{N}])`, "giu");
}

export interface MatchPart {
  text: string;
  match: boolean;
}

// Zerlegt Text in das, was zum Muster passt, und das dazwischen, in seiner Reihenfolge.
export function splitMatches(text: string, pattern: RegExp): MatchPart[] {
  const parts: MatchPart[] = [];
  let at = 0;
  for (const found of text.matchAll(pattern)) {
    if (found.index > at) {
      parts.push({ text: text.slice(at, found.index), match: false });
    }
    parts.push({ text: found[0], match: true });
    at = found.index + found[0].length;
  }
  if (at < text.length) {
    parts.push({ text: text.slice(at), match: false });
  }
  return parts;
}
