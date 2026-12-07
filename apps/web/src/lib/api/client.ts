import createFetchClient from "openapi-fetch";
import createQueryClient from "openapi-react-query";
import { clientError, toApiError } from "./errors.ts";
import type { paths } from "./schema";

const REQUEST_TIMEOUT_MS = 15_000;
// Pflicht-Header für schreibende Aufrufe (apps/server/internal/api).
const CSRF_HEADER = "X-Nacho-Csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// Antworten, die keinen Körper haben dürfen; `new Response` nimmt für sie keinen an.
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// Die Frist gilt für die ganze Antwort, auch für ihren Körper: Bleibt er stehen, bricht der Aufruf mit `timeout` ab, reißt er ab, mit `network`.
function request(input: Request): Promise<Response> {
  return send(input, false);
}

// Für einen Körper, der nach und nach kommt (die Exporte): Die Frist gilt bis zu den Headern, danach liest der Client, solange er kommt. Als `fetch` eines einzelnen Aufrufs.
export function streamedRequest(input: Request): Promise<Response> {
  return send(input, true);
}

async function send(input: Request, streamed: boolean): Promise<Response> {
  const headers = new Headers(input.headers);
  if (!SAFE_METHODS.has(input.method)) {
    headers.set(CSRF_HEADER, "1");
  }
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(new Request(input, { headers, signal: AbortSignal.any([input.signal, timeout.signal]) }));
    // Der Körper gehört zur Antwort: Bleibt er stehen oder reißt ab, ist das derselbe Fehler wie vor den Headern. Nur ein Export, der gelingt, kommt danach weiter.
    if (!streamed || !response.ok) {
      response = await buffered(response);
    }
  } catch (error) {
    if (input.signal.aborted) {
      // Der Aufrufer hat abgebrochen (React Query bei verlassener Ansicht); das ist kein Fehler der API.
      throw error;
    }
    if (timeout.signal.aborted) {
      throw clientError("timeout", "Zeitüberschreitung");
    }
    throw clientError("network", error instanceof Error ? error.message : "Netzwerkfehler");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw await toApiError(response);
  }
  return response;
}

// Die Antwort mit ihrem ganzen Körper, schon gelesen.
async function buffered(response: Response): Promise<Response> {
  const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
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
