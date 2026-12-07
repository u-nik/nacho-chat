import { parseReadRequest, type ReadReply } from "./markdown-protocol.ts";
import { parseReading } from "./markdown-syntax.ts";

// Der Worker, der lange Texte liest (src/lib/markdown-reader.ts). Er misst, wie lange er für jeden braucht, und sagt es mit dem Ergebnis; ob das zu lange war, entscheidet die Seite. Steckt er in einem Text fest, beendet sie ihn: Die Seite selbst wartet nie auf ihn.

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: ReadReply) => void;
}

const scope = globalThis as unknown as WorkerScope;

// Das erste Lesen ist langsamer, bis der Code übersetzt ist; das soll keinen echten Text die Zeitgrenze kosten. Ein Text mit allem, was eine Nachricht haben kann.
const WARMUP =
  "**fett** _kursiv_ ~~weg~~ `code` [Link](https://example.com) <https://example.com>\n\n> Zitat\n\n- eins\n  - zwei\n1. drei\n\n```js\nconst x = 1;\n```\n";

for (let round = 0; round < 20; round += 1) {
  parseReading(WARMUP.repeat(round + 1));
}

scope.onmessage = (event) => {
  const request = parseReadRequest(event.data);
  if (request === null) {
    return;
  }
  const begin = performance.now();
  const reading = parseReading(request.text);
  scope.postMessage({ type: "read", id: request.id, reading, ms: performance.now() - begin });
};
scope.postMessage({ type: "ready" });
