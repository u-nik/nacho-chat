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

test("gegen die Bremse hilft Warten, gegen eine Grenze nicht: nur das eine darf ein Abruf wiederholen", async () => {
  const braked = await toApiError(
    json(429, { code: "rate_limited", error: "too many requests", requestId: "req-2" }, { "Retry-After": "2" }),
  );
  assert.equal(braked.code, "rate_limited");
  assert.equal(isRetryable(braked), true);
  const reached = await toApiError(json(429, { code: "limit_reached", error: "limit", requestId: "req-3" }));
  assert.equal(isRetryable(reached), false);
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

function invalid(fields) {
  return new ApiError({ code: "invalid_request", message: "x", status: 400, requestId: "r", fields });
}

test("der Fehler zu einem Feld kommt aus fields; ein unbekannter Code gilt als invalid", () => {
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

test("nennt der Server ein Feld, das das Formular nicht zeigt, gehört der Fehler über das Formular", () => {
  const error = invalid([{ field: "slug", code: "invalid" }]);
  assert.equal(hasOtherFieldErrors(error, ["name", "slug"]), false);
  assert.equal(hasOtherFieldErrors(error, ["name"]), true);
  assert.equal(hasOtherFieldErrors(invalid([]), ["name"]), false);
  assert.equal(hasOtherFieldErrors(new TypeError("boom"), []), false);
});

test("der Code eines Fehlers, auch eines fremden", () => {
  assert.equal(errorCode(clientError("network", "x")), "network");
  assert.equal(errorCode("irgendwas"), "unknown");
});

test("ein genauerer Text einer Stelle ersetzt den Titel aus dem Katalog, aber nur für seinen Code", () => {
  const titles = Object.fromEntries(Object.keys(ERROR_POLICIES).map((code) => [code, `Titel ${code}`]));
  const limit = new ApiError({ code: "limit_reached", message: "x", status: 409, requestId: "r-9", fields: [] });
  const description = describeError(limit, titles, { limit_reached: "Genauer" });
  assert.equal(description.title, "Genauer");
  assert.equal(description.code, "limit_reached");
  assert.equal(description.requestId, "r-9");
  assert.equal(describeError(invalid([]), titles, { limit_reached: "Genauer" }).title, "Titel invalid_request");
  assert.equal(describeError(limit, titles).title, "Titel limit_reached");
});
