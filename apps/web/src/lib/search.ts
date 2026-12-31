import { LIMITS } from "../constants/limits.ts";
import type { SearchResult, SearchResultList, SearchSort } from "../types/index.ts";
import { lengthOf, trimSpace } from "./text.ts";

// The search as it appears in the address: what for, and what it is narrowed to. `in` is a conversation, `by` a member
// as author; `since` and `until` are days (YYYY-MM-DD) in the person's calendar, both inclusive. `sort` is there only
// for an order other than the newest first.
export interface SearchAddress {
  q?: string | undefined;
  in?: string | undefined;
  by?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
  files?: true | undefined;
  links?: true | undefined;
  threads?: true | undefined;
  sort?: Exclude<SearchSort, "newest"> | undefined;
}

// An address as a form gives it: an empty value and an unchecked box mean "not narrowed".
export type SearchAddressDraft = Omit<SearchAddress, "files" | "links" | "threads" | "sort"> & {
  files?: boolean | undefined;
  links?: boolean | undefined;
  threads?: boolean | undefined;
  sort?: SearchSort | undefined;
};

// What the server is asked for it (GET …/messages).
export interface SearchRequest {
  query: string;
  conversationId?: string;
  authorId?: string;
  since?: string;
  until?: string;
  hasFile?: true;
  hasLink?: true;
  inThreads?: true;
  sort?: SearchSort;
}

// Whether a search looked at whole words only, although the installation (`offered`) finds parts of words as well:
// PostgreSQL answers while the search engine cannot (docs/specification.md 3.12). A pod of the previous release says
// nothing about it.
export function missesParts(pages: Pick<SearchResultList, "partsOfWords">[], offered: boolean): boolean {
  return offered && pages.some((page) => page.partsOfWords === false);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// An earlier year is only there while someone is still typing the year: on the way to 2026, the date field reports the
// years 2, 20 and 202.
const FIRST_YEAR = 1000;

// The start of a day in the person's calendar, shifted by `plusDays` days; null if the day does not exist.
export function dayStart(day: string, plusDays = 0): Date | null {
  const match = DAY.exec(day);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const date = Number(match[3]);
  // February 31 would be March 3, the year 50 the year 1950: not a day anyone meant.
  const meant = new Date(year, month, date);
  if (year < FIRST_YEAR || meant.getFullYear() !== year || meant.getMonth() !== month || meant.getDate() !== date) {
    return null;
  }
  return new Date(year, month, date + plusDays);
}

// Whether a date field reports a day that goes into the search: one that exists, or none any more (empty lifts the
// limit). Anything else is input halfway through and stays in the field.
export function isEnteredDay(value: string): boolean {
  return value === "" || dayStart(value) !== null;
}

// Whether the text can be searched for; empty is not an error but no search yet.
export function queryProblem(query: string): "too_long" | null {
  return lengthOf(trimSpace(query)) > LIMITS.searchQueryLength ? "too_long" : null;
}

// The request for an address; null as long as it holds nothing to search for. A day that does not exist does not narrow
// it.
export function searchRequest(address: SearchAddress): SearchRequest | null {
  const query = trimSpace(address.q ?? "");
  if (query === "" || queryProblem(query) !== null) {
    return null;
  }
  const since = address.since === undefined ? null : dayStart(address.since);
  // "Until" includes the given day: the limit is the start of the next one.
  const until = address.until === undefined ? null : dayStart(address.until, 1);
  return {
    query,
    ...(address.in === undefined ? {} : { conversationId: address.in }),
    ...(address.by === undefined ? {} : { authorId: address.by }),
    ...(since === null ? {} : { since: since.toISOString() }),
    ...(until === null ? {} : { until: until.toISOString() }),
    ...(address.files === true ? { hasFile: true as const } : {}),
    ...(address.links === true ? { hasLink: true as const } : {}),
    ...(address.threads === true ? { inThreads: true as const } : {}),
    ...(address.sort === undefined ? {} : { sort: address.sort }),
  };
}

// The address without what says nothing: this way it holds only what narrows the search or changes its order.
export function searchAddress(address: SearchAddressDraft): SearchAddress {
  const q = trimSpace(address.q ?? "");
  return {
    ...(q === "" ? {} : { q }),
    ...(address.in === undefined || address.in === "" ? {} : { in: address.in }),
    ...(address.by === undefined || address.by === "" ? {} : { by: address.by }),
    ...(address.since === undefined || dayStart(address.since) === null ? {} : { since: address.since }),
    ...(address.until === undefined || dayStart(address.until) === null ? {} : { until: address.until }),
    ...(address.files === true ? { files: true as const } : {}),
    ...(address.links === true ? { links: true as const } : {}),
    ...(address.threads === true ? { threads: true as const } : {}),
    ...(address.sort === undefined || address.sort === "newest" ? {} : { sort: address.sort }),
  };
}

// How many filters an address sets. The order is none: it leaves nothing out.
export function filterCount(address: SearchAddress): number {
  const { q: _q, sort: _sort, ...filters } = searchAddress(address);
  return Object.keys(filters).length;
}

// The matches across the loaded pages, each once, where it came first. By relevance, a message that somebody edited after
// its page was loaded can come again on a later one.
export function searchHits(pages: readonly SearchResultList[]): SearchResult[] {
  const seen = new Set<string>();
  return pages.flatMap((page) => page.items).filter(({ message }) => !seen.has(message.id) && seen.add(message.id));
}

const SPECIAL = /[.*+?^${}()|[\]\\]/g;

// The pattern for the words that matched the search (SearchResult.matches): each as a whole word, case-insensitive.
// null if there is nothing to highlight.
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

// Splits text into what matches the pattern and what lies between, in order.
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
