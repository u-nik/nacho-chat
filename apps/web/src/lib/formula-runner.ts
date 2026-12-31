import { FORMULA_LENGTH_MAX, FORMULA_TIME_MAX_MS } from "../constants/chat.ts";
import { type FormulaRequest, parseFormulaReply } from "./formula-protocol.ts";
import type { FormulaElement } from "./formula-tree.ts";
import { lengthOf } from "./text.ts";
import { workerJobs } from "./worker-jobs.ts";

// Has formulas read by a worker (specification 3.7). One that takes longer than FORMULA_TIME_MAX_MS stays its source.
const read = workerJobs<Omit<FormulaRequest, "id">, FormulaElement>({
  task: "reads formulas",
  timeMaxMs: FORMULA_TIME_MAX_MS,
  start: () => new Worker(new URL("./formula-worker.ts", import.meta.url), { type: "module", name: "formula" }),
  reply: (data) => {
    const reply = parseFormulaReply(data);
    return reply?.type === "formula" ? { type: "done", id: reply.id, result: reply.formula } : reply;
  },
  request: (id, job) => ({ id, ...job }) satisfies FormulaRequest,
});

// The elements of a formula; null: it stays its source. Fails if the worker does not load.
export async function readFormula(source: string, display: boolean): Promise<FormulaElement | null> {
  return lengthOf(source) > FORMULA_LENGTH_MAX || typeof Worker === "undefined"
    ? null
    : await read({ source, display });
}
