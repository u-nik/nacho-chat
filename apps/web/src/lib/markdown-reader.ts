import {
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_SYNC_LENGTH,
  MARKDOWN_TIME_MAX_MS,
  MARKDOWN_WORKER_STALL_MS,
} from "../constants/chat.ts";
import { parseReadReply, type ReadRequest } from "./markdown-protocol.ts";
import {
  forget,
  forgetReading,
  knownReading,
  newReadings,
  PLAIN,
  type Reading,
  readMarkdown,
  recall,
  remember,
} from "./markdown-syntax.ts";

// Reads other people's texts before the rendering shows them, with a time limit (specification 3.7). The page reads
// short ones itself right away: even a deliberately crafted one costs only milliseconds there. A worker reads longer
// ones, one after another. If it needs longer than MARKDOWN_TIME_MAX_MS for one, the text is shown as text; if it gets
// stuck, it is terminated and a new one reads the rest. If no worker can be started, every long text is shown as text.

const listeners = new Set<() => void>();
// What the worker has said about long texts. Kept apart from what the page reads itself (readMarkdown): a verdict due
// to the time limit applies only to the rendering, not to the question of where code is in a text. Otherwise editing
// such a message would take IDs in code for mentions, but saving would not.
const verdicts = newReadings();

// A text and whether the Space it is in has formulas.
interface Asked {
  text: string;
  formulas: boolean;
}
const isFor = (asked: Asked | null, text: string, formulas: boolean): boolean =>
  asked !== null && asked.text === text && asked.formulas === formulas;

// What is waiting for the worker, in the order of the requests.
const queue: Asked[] = [];
let worker: Worker | null = null;
// The worker has warmed up and accepts texts.
let ready = false;
let unavailable = false;
let sequence = 0;
// The text the worker is reading right now, and the timer that terminates it if it gets stuck.
let current: (Asked & { id: number; stall: ReturnType<typeof setTimeout>; forgotten: boolean }) | null = null;

function settle({ text, formulas }: Asked, reading: Reading): void {
  remember(verdicts, text, formulas, reading);
  for (const listener of listeners) {
    listener();
  }
}

function giveUp(): void {
  unavailable = true;
  worker?.terminate();
  worker = null;
  for (const asked of queue.splice(0)) {
    settle(asked, PLAIN);
  }
}

function next(): void {
  if (worker === null || !ready || current !== null) {
    return;
  }
  for (let asked = queue.shift(); asked !== undefined; asked = queue.shift()) {
    if (readingNow(asked.text, asked.formulas) === undefined) {
      sequence += 1;
      current = { ...asked, id: sequence, stall: setTimeout(stalled, MARKDOWN_WORKER_STALL_MS), forgotten: false };
      worker.postMessage({ ...asked, id: sequence } satisfies ReadRequest);
      return;
    }
  }
}

function receive(data: unknown): void {
  const reply = parseReadReply(data);
  if (reply === null) {
    return;
  }
  if (reply.type === "ready") {
    ready = true;
  } else if (current !== null && reply.id === current.id) {
    clearTimeout(current.stall);
    const read = current;
    current = null;
    if (!read.forgotten) {
      settle(read, reply.ms > MARKDOWN_TIME_MAX_MS ? PLAIN : reply.reading);
    }
  }
  next();
}

function start(): void {
  ready = false;
  try {
    worker = new Worker(new URL("./markdown-worker.ts", import.meta.url), { type: "module", name: "markdown" });
  } catch {
    giveUp();
    return;
  }
  worker.onmessage = (event: MessageEvent<unknown>) => receive(event.data);
  // A worker that cannot be loaded reports only here; one that runs catches the parser's errors itself.
  worker.onerror = () => {
    if (current !== null) {
      clearTimeout(current.stall);
      settle(current, PLAIN);
      current = null;
    }
    giveUp();
  };
}

// The worker is stuck on a text: the text is shown as text, and a new worker reads the rest.
function stalled(): void {
  if (current !== null) {
    const stuck = current;
    current = null;
    settle(stuck, PLAIN);
  }
  worker?.terminate();
  worker = null;
  start();
}

// What is already settled about a text now: the page reads short texts for this right away. undefined while a long one
// waits for the worker (requestReading).
export function readingNow(text: string, formulas: boolean): Reading | undefined {
  if (text.length <= MARKDOWN_SYNC_LENGTH || text.length > MARKDOWN_LENGTH_MAX) {
    return readMarkdown(text, formulas);
  }
  return recall(verdicts, text, formulas) ?? knownReading(text, formulas);
}

// Whether the rendering may show a text as Markdown; undefined while a long one waits for the worker. Only the verdict,
// not the parsed object: that is created anew as soon as the cache has evicted it, and whoever reads it through
// useSyncExternalStore would then see a new state on every render and render without end.
export function markdownNow(text: string, formulas: boolean): boolean | undefined {
  return readingNow(text, formulas)?.markdown;
}

// Asks the worker to read a long text; whoever listens (subscribeReadings) learns when it has been read.
export function requestReading(text: string, formulas: boolean): void {
  const reads = isFor(current, text, formulas);
  if (current !== null && reads) {
    current.forgotten = false;
  }
  if (readingNow(text, formulas) !== undefined || reads || queue.some((asked) => isFor(asked, text, formulas))) {
    return;
  }
  if (unavailable || typeof Worker === "undefined") {
    settle({ text, formulas }, PLAIN);
    return;
  }
  queue.push({ text, formulas });
  if (worker === null) {
    start();
  }
  next();
}

// Forgets a text that must not be kept once it is no longer shown (a self-deleting message, specification 3.7), however
// it was read.
export function forgetText(text: string): void {
  forgetReading(text);
  forget(verdicts, text);
  for (const formulas of [true, false]) {
    const waiting = queue.findIndex((asked) => isFor(asked, text, formulas));
    if (waiting >= 0) {
      queue.splice(waiting, 1);
    }
  }
  if (current?.text === text) {
    current.forgotten = true;
  }
}

export function subscribeReadings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
