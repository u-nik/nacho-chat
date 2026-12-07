import type { BrowserContext } from "@playwright/test";

const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;
// Unter diesem Namen meldet die Seite eine Verletzung der Content-Security-Policy an den Test.
const CSP_BINDING = "nachoE2eCspViolation";
// So meldet Chromium jede Antwort mit einem Fehlerstatus in der Konsole.
const FAILED_RESPONSE = /^Failed to load resource: the server responded with a status of (\d{3})\b/;

export type FindingKind = "csp" | "console" | "pageerror";

export interface Finding {
  kind: FindingKind;
  text: string;
  /** Bei einer fehlgeschlagenen Antwort die Adresse des Aufrufs, sonst die Stelle im Skript oder die Seite. */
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
 * Wacht darüber, was die Anwendung dem Browser meldet: Verletzungen der Content-Security-Policy, Fehler in der
 * Konsole und unbehandelte Ausnahmen. Jede Meldung, die der Test nicht ausdrücklich erwartet, lässt ihn scheitern.
 * Die Seiten von Keycloak gehören nicht zur Anwendung und bleiben außen vor.
 */
export class PageGuard {
  private readonly findings: Finding[] = [];
  private readonly allowances: Allowance[] = [];

  /** Beobachtet alle Seiten des Kontexts, auch die, die erst später aufgehen. */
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
      const text = `${report.directive} verletzt durch ${report.blocked}`;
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
   * Erwartet Antworten mit diesem Status auf Aufrufe, deren Pfad passt, etwa die 412 eines veralteten Formulars.
   * Der Browser schreibt jede solche Antwort als Fehler in die Konsole.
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
   * Erwartet, dass die API ohne Session mit 401 antwortet: Der Test führt durch einen Zustand ohne Anmeldung, und
   * genau an dieser Antwort erkennt ihn die Anwendung.
   */
  allowSignedOut(): void {
    this.allowStatus(401, /^\/api\/v1\//);
  }

  /** Erwartet Fehler in der Konsole und unbehandelte Ausnahmen, deren Text passt. */
  allowConsole(pattern: RegExp): void {
    this.allowances.push({ matches: (finding) => finding.kind !== "csp" && pattern.test(finding.text) });
  }

  /** Alles, was die Seite gemeldet hat und der Test nicht erwartet. Eine Verletzung der CSP ist nie erwartet. */
  unexpected(): Finding[] {
    return this.findings.filter((finding) => !this.allowances.some((allowance) => allowance.matches(finding)));
  }
}
