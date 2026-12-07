import assert from "node:assert/strict";
import test from "node:test";
import { api, streamedRequest } from "../../src/lib/api/client.ts";

const encoder = new TextEncoder();
// Im Browser gilt die Adresse der Seite; Node braucht eine ganze.
const baseUrl = "http://nacho.test/";

// Eine Antwort, deren Körper nach dem ersten Stück stehen bleibt, bis `finish` ihn schließt oder `drop` die Verbindung abreißen lässt. Bricht der Aufruf ab, bricht auch der Körper ab, wie im Browser.
function stallingServer(status = 200) {
  let body;
  const server = {
    // Der Rest kommt; einen abgebrochenen Körper lässt das, wie er ist.
    finish: () => {
      try {
        body.enqueue(encoder.encode('"1.0.0"}'));
        body.close();
      } catch {
        // Schon abgebrochen.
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

test("bleibt der Körper einer Antwort stehen, bricht der Aufruf nach der Frist ab", async (t) => {
  const server = stallingServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Als `timeout`, den React Query wiederholt, nicht als abgebrochenes Lesen.
  const failed = assert.rejects(api.GET("/api/version", { baseUrl }), { name: "ApiError", code: "timeout" });
  await settle();
  t.mock.timers.tick(15_000);
  await settle();
  // Was danach noch käme, kommt zu spät.
  server.finish();
  await failed;
});

test("bleibt der Körper eines Fehlers stehen, ist der Fehler die Frist", async (t) => {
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

test("reißt die Verbindung nach den Headern ab, ist das ein Fehler des Netzes, der wiederholt wird", async (t) => {
  const server = stallingServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  const failed = assert.rejects(api.GET("/api/version", { baseUrl }), { name: "ApiError", code: "network" });
  await settle();
  server.drop();
  await failed;
});

test("eine Antwort ohne Körper kommt an, wie sie ist", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const { response, error } = await api.GET("/api/version", { baseUrl });
  assert.equal(response.status, 204);
  assert.equal(error, undefined);
});

test("einen Export liest der Client nach den Headern ohne Frist, solange er kommt", async (t) => {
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
