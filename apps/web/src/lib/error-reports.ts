import { ApiError, hasErrorCode, isRetryable } from "./api/errors.ts";
import type { components } from "./api/schema";

// What the client says about its own errors (docs/specification.md 4.4): where they are, never what they met. A message
// can quote what somebody wrote, an address names a Space or a conversation: neither leaves the page.

export type ErrorReport = components["schemas"]["ClientErrorReport"];
export type ErrorKind = ErrorReport["kind"];

// A page that fails in a loop is worth a few reports, not thousands.
export const REPORTS_PER_PAGE = 10;
export const FRAMES_PER_REPORT = 30;

// The forms of the API description (`ClientErrorReport`), which the server checks as well; a unit test compares them.
export const NAME_FORM = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
export const FRAME_FORM =
  /^(document|assets\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}-[A-Za-z0-9_-]{8}\.js):[0-9]{1,7}:[0-9]{1,7}$/;
export const ROUTE_FORM = /^(\/(\$[A-Za-z]+|[a-z]+(-[a-z]+)*))*\/?$/;
export const ROUTE_MAX_LENGTH = 128;

// The place at the end of a line of a stack, as every browser writes it: address, line, column.
const PLACE = /([a-z-]+:\/\/[^\s()]+?):(\d+):(\d+)\)?$/i;
const FOREIGN_SCRIPT = /^(?:[a-z-]+-extension|webkit-masked-url):/i;
// The browsers' texts for a script of the build that did not load. They all throw a plain TypeError for it, and the
// file they name is not part of the stack.
const CHUNK_NOT_LOADED = /dynamically imported module|importing a module script failed/i;

// The places of a stack, the innermost first. The message, which the stack repeats in some browsers, goes first: a line
// of it could look like a place.
function placesOf(error: Error): { address: string; line: string; column: string }[] {
  const stack = typeof error.stack === "string" ? error.stack : "";
  return stack
    .replace(error.message, () => "")
    .split("\n")
    .flatMap((text) => {
      const [, address, line, column] = PLACE.exec(text.trim()) ?? [];
      return address && line && column ? [{ address, line, column }] : [];
    });
}

// The file of an address in the form of a report; null for what is not of this page: the browser, another origin.
function fileOf(address: string, origin: string): string | null {
  if (!address.startsWith(`${origin}/`)) {
    return null;
  }
  const [path = ""] = address.slice(origin.length + 1).split(/[?#]/);
  // Like api, which takes every path without an extension for a route of the client: the page itself.
  return /\.[^/]*$/.test(path) ? path : "document";
}

function isNoise(kind: ErrorKind, thrown: unknown): boolean {
  if (thrown === null || thrown === undefined) {
    // An event without an error: a script of another origin, or the browser's note on a ResizeObserver.
    return true;
  }
  if (thrown instanceof ApiError) {
    // The answer of the server or its absence. A view that shows it is no failure of the client; one nobody handles is,
    // unless it passes by itself or the session has ended.
    return kind === "render" || isRetryable(thrown) || hasErrorCode(thrown, "unauthenticated");
  }
  if (!(thrown instanceof Error)) {
    return false;
  }
  if (thrown.name === "AbortError") {
    return true;
  }
  const [innermost] = placesOf(thrown);
  return innermost !== undefined && FOREIGN_SCRIPT.test(innermost.address);
}

function nameOf(thrown: unknown): string {
  if (!(thrown instanceof Error)) {
    return "NonError";
  }
  if (CHUNK_NOT_LOADED.test(thrown.message)) {
    return "ChunkLoadError";
  }
  return NAME_FORM.test(thrown.name) ? thrown.name : "Error";
}

export interface ReportingPage {
  build: string;
  origin: string;
  online: () => boolean;
  // Pattern of the route on show, once the router knows it.
  route: () => string | undefined;
  send: (report: ErrorReport) => Promise<unknown>;
}

// Reduces what was thrown to a report; null if there is nothing to report.
export function reduceError(
  kind: ErrorKind,
  thrown: unknown,
  page: Pick<ReportingPage, "build" | "origin" | "route">,
): ErrorReport | null {
  if (isNoise(kind, thrown)) {
    return null;
  }
  const stack =
    thrown instanceof Error
      ? placesOf(thrown)
          .flatMap(({ address, line, column }) => {
            const frame = `${fileOf(address, page.origin)}:${line}:${column}`;
            return FRAME_FORM.test(frame) ? [frame] : [];
          })
          .slice(0, FRAMES_PER_REPORT)
      : [];
  const route = page.route();
  return {
    build: page.build,
    kind,
    name: nameOf(thrown),
    stack,
    ...(route !== undefined && route.length <= ROUTE_MAX_LENGTH && ROUTE_FORM.test(route) ? { route } : {}),
  };
}

// Reports an error once per page, whichever way it arrives, and at most REPORTS_PER_PAGE different ones. While offline,
// and if the report itself fails, it is lost: nothing here may throw or wait.
export function createErrorReporter(page: ReportingPage): (kind: ErrorKind, thrown: unknown) => void {
  const reported = new Set<string>();
  return (kind, thrown) => {
    try {
      if (reported.size >= REPORTS_PER_PAGE || !page.online()) {
        return;
      }
      const report = reduceError(kind, thrown, page);
      const key = report && [report.name, ...report.stack].join("\n");
      if (report === null || key === null || reported.has(key)) {
        return;
      }
      reported.add(key);
      page.send(report).catch(() => undefined);
    } catch {
      // An error whose properties throw when read, for one.
    }
  };
}
