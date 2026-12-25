import { isCancelledError } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { createErrorReporter, type ErrorKind } from "@/lib/error-reports";
import { publicConfig } from "@/lib/public-config";

declare global {
  // The script in index.html collects the errors from before this module ran and hands them over once.
  var nachoEarlyErrors: (() => (ErrorEvent | PromiseRejectionEvent)[]) | undefined;
}

let currentRoute: () => string | undefined = () => undefined;

const report = createErrorReporter({
  build: publicConfig.build,
  origin: location.origin,
  online: () => navigator.onLine,
  route: () => currentRoute(),
  // The report survives the page: an error often ends in a reload.
  send: (body) => api.POST("/api/v1/client-errors", { body, keepalive: true }),
});

function reportEvent(event: ErrorEvent | PromiseRejectionEvent): void {
  if ("reason" in event) {
    reportClientError("rejection", event.reason);
  } else {
    reportClientError("uncaught", event.error);
  }
}

// Reports an error to the installation, reduced to what `error-reports.ts` lets through. Uncaught errors get here by
// themselves; an error boundary passes on what it caught.
export function reportClientError(kind: ErrorKind, thrown: unknown): void {
  if (publicConfig.clientErrorReports && !isCancelledError(thrown)) {
    report(kind, thrown);
  }
}

export function startErrorReporting(route: () => string | undefined): void {
  currentRoute = route;
  addEventListener("error", reportEvent);
  addEventListener("unhandledrejection", reportEvent);
  for (const event of globalThis.nachoEarlyErrors?.() ?? []) {
    reportEvent(event);
  }
}
