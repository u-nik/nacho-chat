import assert from "node:assert/strict";
import test from "node:test";
import { ERROR_CODES } from "../../src/lib/api/error-codes.ts";
import {
  ApiError,
  CLIENT_ERROR_CODES,
  clientError,
  describeError,
  ERROR_POLICIES,
  errorCode,
  FIELD_ERROR_CODES,
  fieldErrorCode,
  hasErrorCode,
  hasOtherFieldErrors,
  isRetryable,
  toApiError,
} from "../../src/lib/api/errors.ts";

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

test("every code of the API and the client has an entry in the catalog", () => {
  assert.deepEqual(Object.keys(ERROR_POLICIES).sort(), [...ERROR_CODES, ...CLIENT_ERROR_CODES].sort());
});

test("an error response in the uniform format is taken over completely", async () => {
  const error = await toApiError(
    json(401, { code: "unauthenticated", error: "sign-in required", requestId: "req-1", fields: [] }),
  );
  assert.ok(error instanceof ApiError);
  assert.equal(error.code, "unauthenticated");
  assert.equal(error.status, 401);
  assert.equal(error.requestId, "req-1");
  assert.equal(hasErrorCode(error, "unauthenticated"), true);
  assert.equal(isRetryable(error), false);
});

test("waiting helps against the rate limit, not against a limit: a fetch may retry only the former", async () => {
  const braked = await toApiError(
    json(429, { code: "rate_limited", error: "too many requests", requestId: "req-2" }, { "Retry-After": "2" }),
  );
  assert.equal(braked.code, "rate_limited");
  assert.equal(isRetryable(braked), true);
  const reached = await toApiError(json(429, { code: "limit_reached", error: "limit", requestId: "req-3" }));
  assert.equal(isRetryable(reached), false);
});

test("field errors are taken over, broken entries discarded", async () => {
  const error = await toApiError(
    json(400, {
      code: "invalid_request",
      error: "x",
      requestId: "r",
      fields: [{ field: "name", code: "too_long" }, { field: 1 }, null],
    }),
  );
  assert.deepEqual(error.fields, [{ field: "name", code: "too_long" }]);
});

test("an unknown code becomes unknown, not a guessed one", async () => {
  const error = await toApiError(json(418, { code: "teapot", error: "x", requestId: "r" }));
  assert.equal(error.code, "unknown");
  assert.equal(error.status, 418);
});

test("a response without JSON (a proxy's error page) becomes unknown with the ID from the header", async () => {
  const error = await toApiError(
    new Response("<html>Bad Gateway</html>", { status: 502, headers: { "X-Request-Id": "edge-7" } }),
  );
  assert.equal(error.code, "unknown");
  assert.equal(error.requestId, "edge-7");
});

test("a foreign error is never retryable and gets the title of unknown", () => {
  const titles = Object.fromEntries(Object.keys(ERROR_POLICIES).map((code) => [code, `Titel ${code}`]));
  const description = describeError(new TypeError("boom"), titles);
  assert.equal(description.code, "unknown");
  assert.equal(description.title, "Titel unknown");
  assert.equal(description.retryable, false);
  assert.equal(isRetryable(new TypeError("boom")), false);
});

function invalid(fields) {
  return new ApiError({ code: "invalid_request", message: "x", status: 400, requestId: "r", fields });
}

test("the error for a field comes from fields; an unknown code counts as invalid", () => {
  const error = invalid([
    { field: "slug", code: "reserved" },
    { field: "name", code: "brandneu" },
  ]);
  assert.equal(fieldErrorCode(error, "slug"), "reserved");
  assert.equal(fieldErrorCode(error, "name"), "invalid");
  assert.equal(fieldErrorCode(error, "icon"), null);
  assert.equal(fieldErrorCode(new TypeError("boom"), "slug"), null);
  for (const code of FIELD_ERROR_CODES) {
    assert.equal(fieldErrorCode(invalid([{ field: "f", code }]), "f"), code);
  }
});

test("if the server names a field the form does not show, the error belongs above the form", () => {
  const error = invalid([{ field: "slug", code: "invalid" }]);
  assert.equal(hasOtherFieldErrors(error, ["name", "slug"]), false);
  assert.equal(hasOtherFieldErrors(error, ["name"]), true);
  assert.equal(hasOtherFieldErrors(invalid([]), ["name"]), false);
  assert.equal(hasOtherFieldErrors(new TypeError("boom"), []), false);
});

test("the code of an error, a foreign one too", () => {
  assert.equal(errorCode(clientError("network", "x")), "network");
  assert.equal(errorCode("irgendwas"), "unknown");
});

test("a more specific text from a call site replaces the title from the catalog, but only for its code", () => {
  const titles = Object.fromEntries(Object.keys(ERROR_POLICIES).map((code) => [code, `Titel ${code}`]));
  const limit = new ApiError({ code: "limit_reached", message: "x", status: 409, requestId: "r-9", fields: [] });
  const description = describeError(limit, titles, { limit_reached: "Genauer" });
  assert.equal(description.title, "Genauer");
  assert.equal(description.code, "limit_reached");
  assert.equal(description.requestId, "r-9");
  assert.equal(describeError(invalid([]), titles, { limit_reached: "Genauer" }).title, "Titel invalid_request");
  assert.equal(describeError(limit, titles).title, "Titel limit_reached");
});
