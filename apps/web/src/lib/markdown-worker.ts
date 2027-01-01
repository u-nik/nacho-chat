import { parseReadRequest, type ReadReply } from "./markdown-protocol.ts";
import { parseReading } from "./markdown-syntax.ts";

// The worker that reads long texts (src/lib/markdown-reader.ts). It measures how long it takes for each one and says so
// with the result; the page decides whether that was too long. If it gets stuck on a text, the page terminates it: the
// page itself never waits for it.

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: ReadReply) => void;
}

const scope = globalThis as unknown as WorkerScope;

// The first reading is slower until the code is compiled; that should not cost any real text the time limit. A text
// with everything a message can have.
const WARMUP =
  "**bold** _italic_ ~~gone~~ `code` [Link](https://example.com) <https://example.com>\n\n> Quote\n\n- one\n  - two\n1. three\n\n```js\nconst x = 1;\n```\n\n## Heading\n\n| a | b |\n| --- | :-: |\n| 1 | 2 |\n\n$$x^2$$\n\n$$\nx\n$$\n";

for (let round = 0; round < 20; round += 1) {
  parseReading(WARMUP.repeat(round + 1), true);
}

scope.onmessage = (event) => {
  const request = parseReadRequest(event.data);
  if (request === null) {
    return;
  }
  const begin = performance.now();
  const reading = parseReading(request.text, request.formulas);
  scope.postMessage({ type: "read", id: request.id, reading, ms: performance.now() - begin });
};
scope.postMessage({ type: "ready" });
