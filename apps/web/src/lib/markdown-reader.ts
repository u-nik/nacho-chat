import {
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_SYNC_LENGTH,
  MARKDOWN_TIME_MAX_MS,
  MARKDOWN_WORKER_STALL_MS,
} from "../constants/chat.ts";
import { parseReadReply, type ReadRequest } from "./markdown-protocol.ts";
import { forgetReading, knownReading, PLAIN, type Reading, readMarkdown, remember } from "./markdown-syntax.ts";

// Reads other people's texts before the rendering shows them, with a time limit (specification 3.7). The page reads
// short ones itself right away: even a deliberately crafted one costs only milliseconds there. A worker reads longer
// ones, one after another. If it needs longer than MARKDOWN_TIME_MAX_MS for one, the text is shown as text; if it gets
// stuck, it is terminated and a new one reads the rest. If no worker can be started, every long text is shown as text.

const listeners = new Set<() => void>();
// What the worker has said about long texts. Kept apart from what the page reads itself (readMarkdown): a verdict due
// to the time limit applies only to the rendering, not to the question of where code is in a text. Otherwise editing
// such a message would take IDs in code for mentions, but saving would not.
const verdicts = new Map<string, Reading>();
// What is waiting for the worker, in the order of the requests.
const queue: string[] = [];
let worker: Worker | null = null;
// The worker has warmed up and accepts texts.
let ready = false;
let unavailable = false;
let sequence = 0;
// The text the worker is reading right now, and the timer that terminates it if it gets stuck.
let current: { id: number; text: string; stall: ReturnType<typeof setTimeout>; forgotten: boolean } | null = null;

function settle(text: string, reading: Reading): void {
  remember(verdicts, text, reading);
  for (const listener of listeners) {
    listener();
  }
}

function giveUp(): void {
  unavailable = true;
  worker?.terminate();
  worker = null;
  for (const text of queue.splice(0)) {
    settle(text, PLAIN);
  }
}

function next(): void {
  if (worker === null || !ready || current !== null) {
    return;
  }
  for (let text = queue.shift(); text !== undefined; text = queue.shift()) {
    if (readingNow(text) === undefined) {
      sequence += 1;
      current = { id: sequence, text, stall: setTimeout(stalled, MARKDOWN_WORKER_STALL_MS), forgotten: false };
      worker.postMessage({ id: sequence, text } satisfies ReadRequest);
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
    const { text, forgotten } = current;
    current = null;
    if (!forgotten) {
      settle(text, reply.ms > MARKDOWN_TIME_MAX_MS ? PLAIN : reply.reading);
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
      settle(current.text, PLAIN);
      current = null;
    }
    giveUp();
  };
}

// The worker is stuck on a text: the text is shown as text, and a new worker reads the rest.
function stalled(): void {
  if (current !== null) {
    const { text } = current;
    current = null;
    settle(text, PLAIN);
  }
  worker?.terminate();
  worker = null;
  start();
}

// What is already settled about a text now: the page reads short texts for this right away. undefined while a long one
// waits for the worker (requestReading).
export function readingNow(text: string): Reading | undefined {
  if (text.length <= MARKDOWN_SYNC_LENGTH || text.length > MARKDOWN_LENGTH_MAX) {
    return readMarkdown(text);
  }
  return verdicts.get(text) ?? knownReading(text);
}

// Whether the rendering may show a text as Markdown; undefined while a long one waits for the worker. Only the verdict,
// not the parsed object: that is created anew as soon as the cache has evicted it, and whoever reads it through
// useSyncExternalStore would then see a new state on every render and render without end.
export function markdownNow(text: string): boolean | undefined {
  return readingNow(text)?.markdown;
}

// Asks the worker to read a long text; whoever listens (subscribeReadings) learns when it has been read.
export function requestReading(text: string): void {
  if (current?.text === text) {
    current.forgotten = false;
  }
  if (readingNow(text) !== undefined || current?.text === text || queue.includes(text)) {
    return;
  }
  if (unavailable || typeof Worker === "undefined") {
    settle(text, PLAIN);
    return;
  }
  queue.push(text);
  if (worker === null) {
    start();
  }
  next();
}

// Forgets a text that must not be kept once it is no longer shown (a self-deleting message, specification 3.7).
export function forgetText(text: string): void {
  forgetReading(text);
  verdicts.delete(text);
  const waiting = queue.indexOf(text);
  if (waiting >= 0) {
    queue.splice(waiting, 1);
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
