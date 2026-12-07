import assert from "node:assert/strict";
import test from "node:test";
import { api, streamedRequest } from "../../src/lib/api/client.ts";

const encoder = new TextEncoder();
// In the browser the page URL applies; Node needs an absolute one.
const baseUrl = "http://nacho.test/";

// A response whose body stalls after the first chunk until `finish` closes it or `drop` breaks the connection. If
// the call aborts, the body aborts too, as in the browser.
function stallingServer(status = 200) {
  let body;
  const server = {
    // The rest arrives; this leaves an aborted body as it is.
    finish: () => {
      try {
        body.enqueue(encoder.encode('"1.0.0"}'));
        body.close();
      } catch {
        // Already aborted.
      }
    },
    drop: () => body.error(new TypeError("network error")),
    fetch: async (request) => {
      const stream = new ReadableStream({
        start(controller) {
          body = controller;
          controller.enqueue(encoder.encode('{"version":'));
        },
      });
      request.signal.addEventListener("abort", () => body.error(request.signal.reason));
      return new Response(stream, { status, headers: { "Content-Type": "application/json" } });
    },
  };
  return server;
}

async function settle() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("if the body of a response stalls, the call aborts after the timeout", async (t) => {
  const server = stallingServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // As `timeout`, which React Query retries, not as an aborted read.
  const failed = assert.rejects(api.GET("/api/version", { baseUrl }), { name: "ApiError", code: "timeout" });
  await settle();
  t.mock.timers.tick(15_000);
  await settle();
  // Whatever would still arrive after that comes too late.
  server.finish();
  await failed;
});

test("if the body of an error stalls, the error is the timeout", async (t) => {
  const server = stallingServer(503);
  t.mock.method(globalThis, "fetch", server.fetch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failed = assert.rejects(api.GET("/api/version", { baseUrl }), { name: "ApiError", code: "timeout" });
  await settle();
  t.mock.timers.tick(15_000);
  await settle();
  server.finish();
  await failed;
});

test("if the connection breaks after the headers, that is a network error that is retried", async (t) => {
  const server = stallingServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  const failed = assert.rejects(api.GET("/api/version", { baseUrl }), { name: "ApiError", code: "network" });
  await settle();
  server.drop();
  await failed;
});

test("a response without a body arrives as it is", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const { response, error } = await api.GET("/api/version", { baseUrl });
  assert.equal(response.status, 204);
  assert.equal(error, undefined);
});

test("the client reads an export after the headers without a timeout, as long as it keeps coming", async (t) => {
  const server = stallingServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const call = api.GET("/api/version", { baseUrl, fetch: streamedRequest });
  await settle();
  t.mock.timers.tick(60_000);
  await settle();
  server.finish();
  const { data } = await call;
  assert.deepEqual(data, { version: "1.0.0" });
});
