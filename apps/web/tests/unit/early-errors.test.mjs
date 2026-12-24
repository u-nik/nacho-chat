import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { FRAME_FORM, NAME_FORM } from "../../src/lib/error-reports.ts";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const CONTENT = "see you at the clinic, Klaus";

// Runs the script for early errors in index.html's <head>, with just as much of a page as it uses.
function open({ clientErrorReports = true, onLine = true, config } = {}) {
  const script = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)][0];
  assert.match(script[1], /nachoEarlyErrors/, "the first script in <head> also hears of errors in the others");
  const listeners = [];
  const sent = [];
  const window = {};
  vm.runInNewContext(script[1], {
    window,
    Error,
    JSON,
    navigator: { onLine },
    location: { origin: "https://app.nacho.example" },
    document: {
      getElementById: (id) => {
        assert.equal(id, "public-config");
        return { textContent: config ?? JSON.stringify({ build: "1.2.3", clientErrorReports }) };
      },
    },
    addEventListener: (type, listener, capture = false) => void listeners.push([type, listener, capture]),
    removeEventListener: (type, listener, capture = false) => {
      const index = listeners.findIndex(
        ([otherType, other, captures]) => otherType === type && other === listener && captures === capture,
      );
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    },
    fetch: async (address, init) => {
      sent.push({ address, method: init.method, headers: { ...init.headers }, body: JSON.parse(init.body) });
      throw new Error("offline after all");
    },
  });
  return {
    sent,
    takeOver: () => window.nachoEarlyErrors(),
    fire: (type, event = {}) => {
      // What fires at an element only reaches a listener of the window that captures.
      const reached = listeners.filter(([other, , capture]) => other === type && (capture || !event.target));
      for (const [, listener] of reached) {
        listener(event);
      }
    },
  };
}

const unreadable = {
  error: new SyntaxError(CONTENT),
  message: CONTENT,
  filename: "https://app.nacho.example/assets/index-BxYz12-_.js",
  lineno: 1,
  colno: 20344,
};

test("the client takes over what happened before it started, and reports it itself", () => {
  const page = open();
  page.fire("error", unreadable);
  page.fire("unhandledrejection", { reason: CONTENT });
  assert.deepEqual([...page.takeOver()], [unreadable, { reason: CONTENT }]);
  // From here on, the client listens itself.
  page.fire("error", unreadable);
  assert.deepEqual([...page.takeOver()], []);
  page.fire("load");
  assert.deepEqual(page.sent, []);
});

test("if the client never starts, the script reports the first error, without its message", async () => {
  const page = open();
  page.fire("error", { error: null, message: "Script error." });
  page.fire("error", unreadable);
  page.fire("error", { ...unreadable, error: new TypeError(CONTENT) });
  page.fire("load");
  assert.deepEqual(page.sent, [
    {
      address: "/api/v1/client-errors",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nacho-Csrf": "1" },
      body: { build: "1.2.3", kind: "uncaught", name: "SyntaxError", stack: ["assets/index-BxYz12-_.js:1:20344"] },
    },
  ]);
  assert.match(page.sent[0].body.name, NAME_FORM);
  assert.match(page.sent[0].body.stack[0], FRAME_FORM);
  await new Promise((resolve) => setImmediate(resolve));
});

test("a script of the build that did not load is a report too, a picture or a script from elsewhere is none", () => {
  const page = open();
  page.fire("error", { target: { tagName: "IMG", src: "https://app.nacho.example/assets/logo-BxYz12-_.js" } });
  page.fire("error", { target: { tagName: "SCRIPT", src: "https://elsewhere.example/assets/index-BxYz12-_.js" } });
  page.fire("error", { target: { tagName: "SCRIPT", src: "" } });
  page.fire("load");
  assert.deepEqual(page.sent, []);
  page.fire("error", { target: { tagName: "SCRIPT", src: "https://app.nacho.example/assets/index-BxYz12-_.js" } });
  page.fire("load");
  assert.deepEqual(
    page.sent.map(({ body }) => body),
    [{ build: "1.2.3", kind: "uncaught", name: "ChunkLoadError", stack: [] }],
  );
});

test("a name or a place that could be content stays out", () => {
  const page = open();
  const error = new Error(CONTENT);
  error.name = CONTENT;
  page.fire("error", { error, filename: "https://app.nacho.example/s/clinic/c/klaus", lineno: 1, colno: 2 });
  page.fire("load");
  assert.deepEqual(page.sent[0].body, { build: "1.2.3", kind: "uncaught", name: "Error", stack: [] });
});

test("nothing goes out where the installation takes no reports, while offline or without an error", () => {
  for (const settings of [{ clientErrorReports: false }, { onLine: false }, { config: '"__NACHO_PUBLIC_CONFIG__"' }]) {
    const page = open(settings);
    page.fire("error", unreadable);
    page.fire("load");
    assert.deepEqual(page.sent, []);
  }
  const page = open();
  page.fire("load");
  assert.deepEqual(page.sent, []);
});
