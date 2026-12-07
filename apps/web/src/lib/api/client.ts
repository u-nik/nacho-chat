import createFetchClient from "openapi-fetch";
import createQueryClient from "openapi-react-query";
import { clientError, toApiError } from "./errors.ts";
import type { paths } from "./schema";

const REQUEST_TIMEOUT_MS = 15_000;
// Required header for write calls (apps/server/internal/api).
const CSRF_HEADER = "X-Nacho-Csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// Responses that must not have a body; `new Response` accepts none for them.
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// The deadline covers the whole response, including its body: if the body stalls, the call fails with `timeout`; if it
// breaks off, with `network`.
function request(input: Request): Promise<Response> {
  return send(input, false);
}

// For a body that arrives bit by bit (the exports): the deadline applies up to the headers; after that the client reads
// for as long as the body keeps coming. Used as the `fetch` of a single call.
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
    // The body belongs to the response: if it stalls or breaks off, that is the same error as before the headers. Only
    // an export that succeeds is passed on before its body has been read.
    if (!streamed || !response.ok) {
      response = await buffered(response);
    }
  } catch (error) {
    if (input.signal.aborted) {
      // The caller aborted (React Query when a view is left); that is not an API error.
      throw error;
    }
    if (timeout.signal.aborted) {
      throw clientError("timeout", "Timeout");
    }
    throw clientError("network", error instanceof Error ? error.message : "Network error");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw await toApiError(response);
  }
  return response;
}

// The response with its whole body, already read.
async function buffered(response: Response): Promise<Response> {
  const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// A picture as the body of a request (avatar, a Space's icon). The API description declares it as text; what is meant
// is the bytes, which therefore go out unchanged.
export function pictureBody(picture: Blob) {
  return {
    body: picture as unknown as string,
    bodySerializer: () => picture,
    headers: { "Content-Type": "application/octet-stream" },
  };
}

// The single API client. Paths, parameters and responses come from the API description.
export const api = createFetchClient<paths>({ baseUrl: "/", fetch: request, credentials: "same-origin" });
export const $api = createQueryClient(api);
