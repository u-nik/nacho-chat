import assert from "node:assert/strict";
import test from "node:test";
import { ERROR_CODES } from "../../src/lib/api/error-codes.ts";
import {
  ApiError,
  CLIENT_ERROR_CODES,
  describeError,
  ERROR_POLICIES,
  hasErrorCode,
  isRetryable,
  toApiError,
} from "../../src/lib/api/errors.ts";

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

test("jeder Code der API und des Clients hat einen Eintrag im Katalog", () => {
  assert.deepEqual(Object.keys(ERROR_POLICIES).sort(), [...ERROR_CODES, ...CLIENT_ERROR_CODES].sort());
});

test("eine Fehlerantwort im einheitlichen Format wird vollständig übernommen", async () => {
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

test("Feldfehler werden übernommen, kaputte Einträge verworfen", async () => {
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

test("ein unbekannter Code wird zu unknown, nicht zu einem geratenen", async () => {
  const error = await toApiError(json(418, { code: "teapot", error: "x", requestId: "r" }));
  assert.equal(error.code, "unknown");
  assert.equal(error.status, 418);
});

test("eine Antwort ohne JSON (Fehlerseite eines Proxys) wird zu unknown mit der Kennung aus dem Header", async () => {
  const error = await toApiError(
    new Response("<html>Bad Gateway</html>", { status: 502, headers: { "X-Request-Id": "edge-7" } }),
  );
  assert.equal(error.code, "unknown");
  assert.equal(error.requestId, "edge-7");
});

test("ein fremder Fehler ist nie wiederholbar und bekommt den Titel von unknown", () => {
  const titles = Object.fromEntries(Object.keys(ERROR_POLICIES).map((code) => [code, `Titel ${code}`]));
  const description = describeError(new TypeError("boom"), titles);
  assert.equal(description.code, "unknown");
  assert.equal(description.title, "Titel unknown");
  assert.equal(description.retryable, false);
  assert.equal(isRetryable(new TypeError("boom")), false);
});
