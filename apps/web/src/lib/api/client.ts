import createFetchClient from "openapi-fetch";
import createQueryClient from "openapi-react-query";
import { clientError, toApiError } from "./errors.ts";
import type { paths } from "./schema";

const REQUEST_TIMEOUT_MS = 15_000;
// Pflicht-Header für schreibende Aufrufe (apps/server/internal/api).
const CSRF_HEADER = "X-Nacho-Csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function request(input: Request): Promise<Response> {
  const headers = new Headers(input.headers);
  if (!SAFE_METHODS.has(input.method)) {
    headers.set(CSRF_HEADER, "1");
  }
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(new Request(input, { headers, signal: AbortSignal.any([input.signal, timeout]) }));
  } catch (error) {
    if (input.signal.aborted) {
      // Der Aufrufer hat abgebrochen (React Query bei verlassener Ansicht); das ist kein Fehler der API.
      throw error;
    }
    if (timeout.aborted) {
      throw clientError("timeout", "Zeitüberschreitung");
    }
    throw clientError("network", error instanceof Error ? error.message : "Netzwerkfehler");
  }
  if (!response.ok) {
    throw await toApiError(response);
  }
  return response;
}

// Ein Bild als Körper einer Anfrage (Avatar, Icon eines Space). Die Beschreibung nennt ihn als Text; gemeint sind die Bytes, die deshalb unverändert gehen.
export function pictureBody(picture: Blob) {
  return {
    body: picture as unknown as string,
    bodySerializer: () => picture,
    headers: { "Content-Type": "application/octet-stream" },
  };
}

// Der einzige API-Client. Pfade, Parameter und Antworten kommen aus der API-Beschreibung.
export const api = createFetchClient<paths>({ baseUrl: "/", fetch: request, credentials: "same-origin" });
export const $api = createQueryClient(api);
