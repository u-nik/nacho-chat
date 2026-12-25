import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { ApiError, clientError } from "../../src/lib/api/errors.ts";
import {
  createErrorReporter,
  FRAME_FORM,
  FRAMES_PER_REPORT,
  NAME_FORM,
  REPORTS_PER_PAGE,
  ROUTE_FORM,
  ROUTE_MAX_LENGTH,
  reduceError,
} from "../../src/lib/error-reports.ts";

const ORIGIN = "https://app.nacho.example";
const CONTENT = "see you at the clinic, Klaus";
const MAIN = `${ORIGIN}/assets/index-BxYz12-_.js`;

const page = { build: "1.2.3", origin: ORIGIN, route: () => "/s/$slug/c/$conversationId" };

function failure(name, message, stack) {
  const error = new Error(message);
  error.name = name;
  error.stack = stack;
  return error;
}

const reduce = (kind, thrown, changes) => reduceError(kind, thrown, { ...page, ...changes });

test("an error is its name and its places in the build, in the stack of every browser", () => {
  const stacks = {
    v8: [
      `TypeError: ${CONTENT}`,
      `    at Xt (${MAIN}:12:3456)`,
      "    at Array.map (<anonymous>)",
      `    at async Object.load [as loader] (${ORIGIN}/assets/c-Cz4nF6n_.js:1:200)`,
      `    at eval (eval at Xt (${MAIN}:1:1), <anonymous>:1:1)`,
      `    at ${ORIGIN}/s/clinic/c/0190a5c2:20:5`,
    ],
    gecko: [
      `Xt@${MAIN}:12:3456`,
      `loader@${ORIGIN}/assets/c-Cz4nF6n_.js:1:200`,
      "@resource://gre/modules/x.js:1:1",
      `@${ORIGIN}/s/clinic/c/0190a5c2?q=clinic#clinic:20:5`,
      "",
    ],
    webkit: [
      `Xt@${MAIN}:12:3456`,
      "map@[native code]",
      `loader@${ORIGIN}/assets/c-Cz4nF6n_.js:1:200`,
      `global code@${ORIGIN}/s/clinic/c/0190a5c2:20:5`,
    ],
  };
  for (const [browser, lines] of Object.entries(stacks)) {
    assert.deepEqual(
      reduce("uncaught", failure("TypeError", CONTENT, lines.join("\n"))),
      {
        build: "1.2.3",
        kind: "uncaught",
        name: "TypeError",
        stack: ["assets/index-BxYz12-_.js:12:3456", "assets/c-Cz4nF6n_.js:1:200", "document:20:5"],
        route: "/s/$slug/c/$conversationId",
      },
      browser,
    );
  }
});

// The point of all this: whatever a message, a name, a stack or a thrown value says, none of it leaves the page.
test("a report carries nothing of the content an error met", () => {
  const messages = [
    CONTENT,
    `${CONTENT}\n    at Klaus (${ORIGIN}/assets/klaus-clinic00.js:1:1)\nlast line`,
    `Unexpected token 's', "${CONTENT}" is not valid JSON`,
    `cannot open ${ORIGIN}/s/clinic/c/0190a5c2?q=klaus`,
    `(${CONTENT}`,
  ];
  const thrown = messages.flatMap((message) => [
    new TypeError(message),
    failure("Error", message, `Error: ${message}\n    at Xt (${MAIN}:12:3456)`),
    failure(CONTENT, message, `${CONTENT}: ${message}\n    at ${CONTENT} (${MAIN}:12:3456)`),
    failure("Error", message, `Error: ${message}\n    at Klaus (${ORIGIN}/clinic/klaus.js:1:1)`),
    failure("Error", message, `Error: ${message}\n    at Klaus (https://clinic.example/assets/klaus-clinic00.js:1:1)`),
    message,
    { name: "Klaus", message, stack: `Klaus: ${message}` },
    [message],
    Object.assign(new Error(message), { body: message, cause: new Error(message) }),
  ]);
  for (const error of thrown) {
    for (const kind of ["uncaught", "rejection", "render"]) {
      for (const route of [
        "/s/clinic klaus",
        "/s/$slug?q=clinic",
        `/s/${"clinic/".repeat(30)}`,
        "/s/Klaus/c/0190a5c2",
      ]) {
        const report = reduce(kind, error, { route: () => route });
        assert.ok(report);
        assert.doesNotMatch(JSON.stringify(report), /clinic|klaus|0190a5c2|https/i);
        assert.deepEqual(Object.keys(report), ["build", "kind", "name", "stack"]);
      }
    }
  }
});

test("a thrown value that is no error, a name of another form and a script that did not load have fixed names", () => {
  assert.equal(reduce("rejection", CONTENT).name, "NonError");
  assert.equal(reduce("rejection", new DOMException(CONTENT, "QuotaExceededError")).name, "QuotaExceededError");
  assert.equal(reduce("uncaught", failure("Error: 1", "", "")).name, "Error");
  for (const text of [
    `Failed to fetch dynamically imported module: ${MAIN}`,
    `error loading dynamically imported module: ${MAIN}`,
    "Importing a module script failed.",
  ]) {
    assert.deepEqual(reduce("render", failure("TypeError", text, `TypeError: ${text}`)), {
      build: "1.2.3",
      kind: "render",
      name: "ChunkLoadError",
      stack: [],
      route: "/s/$slug/c/$conversationId",
    });
  }
});

test("a deep stack is cut, and a route comes only as a pattern", () => {
  const deep = Array.from({ length: 100 }, (_, i) => `    at Xt (${MAIN}:${i + 1}:1)`).join("\n");
  const report = reduce("uncaught", failure("RangeError", "", `RangeError\n${deep}`), { route: () => undefined });
  assert.equal(report.stack.length, FRAMES_PER_REPORT);
  assert.equal(report.stack[0], "assets/index-BxYz12-_.js:1:1");
  assert.ok(!("route" in report));
});

test("known noise is no error of the client", () => {
  const extension = (address) =>
    failure("TypeError", CONTENT, `TypeError\n    at x (${address}:1:2)\n    at y (${MAIN}:1:2)`);
  const noise = {
    "an event without an error": undefined,
    "an event with null": null,
    "an aborted request": new DOMException("The user aborted a request.", "AbortError"),
    "an extension of Chrome": extension("chrome-extension://abcdef/inject.js"),
    "an extension of Firefox": extension("moz-extension://0190a5c2/content.js"),
    "an extension of Safari": extension("safari-web-extension://0190a5c2/content.js"),
    "a script Safari hides": extension("webkit-masked-url://hidden/"),
    "no connection": clientError("network", CONTENT),
    "an answer that took too long": clientError("timeout", CONTENT),
    "an ended session": new ApiError({ code: "unauthenticated", message: "", status: 401, requestId: "", fields: [] }),
  };
  for (const [what, thrown] of Object.entries(noise)) {
    for (const kind of ["uncaught", "rejection", "render"]) {
      assert.equal(reduce(kind, thrown), null, `${what}, ${kind}`);
    }
  }
  // An extension further down only called into the page.
  assert.ok(
    reduce(
      "uncaught",
      failure("TypeError", "", `    at y (${MAIN}:1:2)\n    at x (chrome-extension://abcdef/a.js:1:2)`),
    ),
  );
});

test("an answer of the server counts where nobody handles it, not where a view shows it", () => {
  const refused = new ApiError({ code: "invalid_request", message: CONTENT, status: 400, requestId: "", fields: [] });
  assert.equal(reduce("render", refused), null);
  assert.equal(reduce("rejection", refused).name, "ApiError");
});

function reporter(changes = {}) {
  const sent = [];
  const report = createErrorReporter({
    ...page,
    online: () => true,
    send: async (body) => void sent.push(body),
    ...changes,
  });
  return { report, sent };
}

const at = (line) => failure("TypeError", CONTENT, `    at Xt (${MAIN}:${line}:1)`);

test("each error goes out once per page, however it arrives, and ten at the most", () => {
  const { report, sent } = reporter();
  for (let i = 0; i < 5; i++) {
    report("uncaught", at(1));
    report("render", at(1));
  }
  assert.equal(sent.length, 1);
  for (let line = 2; line < 50; line++) {
    report("rejection", at(line));
  }
  assert.equal(sent.length, REPORTS_PER_PAGE);
});

test("nothing goes out while offline, and it does not come later", () => {
  let online = false;
  const { report, sent } = reporter({ online: () => online });
  report("uncaught", at(1));
  online = true;
  assert.equal(sent.length, 0);
  report("uncaught", at(1));
  assert.equal(sent.length, 1);
});

test("the report itself never causes an error", async () => {
  const failing = [
    () => Promise.reject(clientError("network", CONTENT)),
    () => {
      throw new Error(CONTENT);
    },
  ];
  for (const send of failing) {
    let calls = 0;
    const { report } = reporter({
      send: () => {
        calls++;
        return send();
      },
    });
    report("uncaught", at(1));
    report("uncaught", at(1));
    assert.equal(calls, 1);
  }
  const { report, sent } = reporter();
  const hostile = new Error(CONTENT);
  Object.defineProperty(hostile, "stack", {
    get() {
      throw new Error(CONTENT);
    },
  });
  report("uncaught", hostile);
  assert.equal(sent.length, 0);
  // An unhandled rejection would fail this file.
  await new Promise((resolve) => setImmediate(resolve));
});

test("the forms are those of the API description, and every route of the client fits", () => {
  const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));
  const { name, stack, route } = spec.components.schemas.ClientErrorReport.properties;
  assert.equal(new RegExp(name.pattern).source, NAME_FORM.source);
  assert.equal(new RegExp(stack.items.pattern).source, FRAME_FORM.source);
  assert.equal(stack.maxItems, FRAMES_PER_REPORT);
  assert.equal(new RegExp(route.pattern).source, ROUTE_FORM.source);
  assert.equal(route.maxLength, ROUTE_MAX_LENGTH);

  const tree = readFileSync(new URL("../../src/routeTree.gen.ts", import.meta.url), "utf8");
  const [, routes] = tree.match(/interface FileRoutesByFullPath \{([\s\S]*?)\n\}/);
  const patterns = [...routes.matchAll(/^ {2}'([^']+)'/gm)].map(([, pattern]) => pattern);
  assert.ok(patterns.length > 20);
  for (const pattern of patterns) {
    assert.match(pattern, ROUTE_FORM);
    assert.ok(pattern.length <= ROUTE_MAX_LENGTH, pattern);
  }
});
