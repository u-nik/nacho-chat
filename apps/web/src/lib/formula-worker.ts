import { formulaTree } from "./formula.ts";
import { type FormulaReply, parseFormulaRequest } from "./formula-protocol.ts";

// The worker that reads formulas (src/lib/formula-runner.ts). If it gets stuck on one, the page terminates it: the page
// itself never waits for it. KaTeX is part of its file, so that it loads nothing on its own.

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: FormulaReply) => void;
}

const scope = globalThis as unknown as WorkerScope;

// The first formula is slower until the code is compiled; that should not cost a real one its time limit.
const WARMUP =
  "\\sum_{i=1}^{n} \\frac{\\sqrt{x_i}}{2} \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} \\text{for} \\mathbb{R}";

for (let round = 0; round < 10; round += 1) {
  formulaTree(WARMUP, true);
}

scope.onmessage = (event) => {
  const request = parseFormulaRequest(event.data);
  if (request !== null) {
    const { id, source, display } = request;
    scope.postMessage({ type: "formula", id, formula: formulaTree(source, display) });
  }
};
scope.postMessage({ type: "ready" });
