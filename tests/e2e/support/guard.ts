import type { BrowserContext } from "@playwright/test";

const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;
// Under this name the page reports a violation of the Content Security Policy to the test.
const CSP_BINDING = "nachoE2eCspViolation";
// This is how Chromium reports every response with an error status in the console.
const FAILED_RESPONSE = /^Failed to load resource: the server responded with a status of (\d{3})\b/;

// What a tab reloads after a random delay (apps/web/src/lib/realtime/cache.ts).
const SPREAD_RELOADS =
  /^\/api\/v1\/spaces\/[^/]+\/(?:commands|conversations|conversations\/[^/]+\/workflows|emoji|groups|members\/[^/]+)$/;

export type FindingKind = "csp" | "console" | "pageerror";

export interface Finding {
  kind: FindingKind;
  text: string;
  /** For a failed response the URL of the request, otherwise the location in the script or the page. */
  url: string;
}

interface CspReport {
  directive: string;
  blocked: string;
}

interface Allowance {
  matches: (finding: Finding) => boolean;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

/**
 * Watches what the application reports to the browser: violations of the Content Security Policy, errors in the console
 * and unhandled exceptions. Every report the test does not explicitly expect makes it fail. The pages of identity
 * providers are not part of the application and are left out.
 */
export class PageGuard {
  private readonly findings: Finding[] = [];
  private readonly allowances: Allowance[] = [];

  /** Watches all pages of the context, including those that only open later. */
  async watch(context: BrowserContext): Promise<void> {
    context.on("console", (message) => {
      if (message.type() !== "error") {
        return;
      }
      const page = message.page()?.url() ?? "";
      this.record(page, { kind: "console", text: message.text(), url: message.location().url || page });
    });
    context.on("weberror", (webError) => {
      const page = webError.page()?.url() ?? "";
      this.record(page, { kind: "pageerror", text: String(webError.error()), url: page });
    });
    await context.exposeBinding(CSP_BINDING, ({ frame }, report: CspReport) => {
      const text = `${report.directive} violated by ${report.blocked}`;
      this.record(frame.url(), { kind: "csp", text, url: frame.url() });
    });
    await context.addInitScript((binding) => {
      document.addEventListener("securitypolicyviolation", (event) => {
        const report = (window as unknown as Record<string, ((report: CspReport) => void) | undefined>)[binding];
        report?.({ directive: event.effectiveDirective, blocked: event.blockedURI });
      });
    }, CSP_BINDING);
  }

  private record(pageUrl: string, finding: Finding): void {
    if (originOf(pageUrl) === APP_ORIGIN) {
      this.findings.push(finding);
    }
  }

  /**
   * Expects responses with this status to requests whose path matches, such as the 412 of an outdated form. The browser
   * writes every such response to the console as an error.
   */
  allowStatus(status: number, path: string | RegExp): void {
    this.allowances.push({
      matches: (finding) => {
        if (finding.kind !== "console" || FAILED_RESPONSE.exec(finding.text)?.[1] !== String(status)) {
          return false;
        }
        const actual = pathOf(finding.url);
        return typeof path === "string" ? actual === path : path.test(actual);
      },
    });
  }

  /**
   * Expects the API to respond with 401 without a session: the test goes through a state without sign-in, and the
   * application recognizes that state by exactly this response.
   */
  allowSignedOut(): void {
    this.allowStatus(401, /^\/api\/v1\//);
  }

  /**
   * Expects that somebody loses a channel or a Space while a tab of theirs is open. After a change, every tab reloads
   * what is spread out within a second. If that falls into the moment in which the person has already lost access but
   * their tab has not heard of it yet or still shows what is lost, the server answers 403 or 404.
   */
  allowLosingAccess(): void {
    this.allowStatus(403, SPREAD_RELOADS);
    this.allowStatus(404, SPREAD_RELOADS);
  }

  /** Expects errors in the console and unhandled exceptions whose text matches. */
  allowConsole(pattern: RegExp): void {
    this.allowances.push({ matches: (finding) => finding.kind !== "csp" && pattern.test(finding.text) });
  }

  /** Everything the page has reported that the test does not expect. A CSP violation is never expected. */
  unexpected(): Finding[] {
    return this.findings.filter((finding) => !this.allowances.some((allowance) => allowance.matches(finding)));
  }
}
