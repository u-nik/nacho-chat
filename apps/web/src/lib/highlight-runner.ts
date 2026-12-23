import type { LanguageRegistration } from "shiki/core";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_TIME_MAX_MS } from "../constants/chat.ts";
import type { CodeLanguage } from "./code-language.ts";
import type { CodeLine } from "./highlight.ts";
import { loadLanguage } from "./highlight-languages.ts";
import { type HighlightRequest, parseHighlightReply } from "./highlight-protocol.ts";

// Has code highlighted without the page ever waiting for it (specification 3.7). A worker does it, one block after
// another. If one takes longer than HIGHLIGHT_TIME_MAX_MS, the worker is terminated, the block stays plain and a new
// worker takes the rest. If no worker can be started, every block stays plain.

interface Job {
  code: string;
  language: CodeLanguage;
  rules: LanguageRegistration[];
  settle: (lines: CodeLine[] | null) => void;
}

// What is waiting for the worker, in the order of the requests.
const queue: Job[] = [];
let worker: Worker | null = null;
// The worker accepts requests: it has started and knows the languages it was given.
let ready = false;
// The languages this worker has been given.
const given = new Set<CodeLanguage>();
let unavailable = false;
let sequence = 0;
// The block the worker is highlighting right now, and the timer that terminates it.
let current: { id: number; job: Job; limit: ReturnType<typeof setTimeout> } | null = null;

function drop(): void {
  worker?.terminate();
  worker = null;
  ready = false;
  given.clear();
  if (current !== null) {
    clearTimeout(current.limit);
    current.job.settle(null);
    current = null;
  }
}

function giveUp(): void {
  unavailable = true;
  drop();
  for (const job of queue.splice(0)) {
    job.settle(null);
  }
}

function next(): void {
  const job = queue[0];
  if (worker === null || !ready || current !== null || job === undefined) {
    return;
  }
  // The rules of the language go first and on their own: taking them in does not count toward the block's time.
  if (!given.has(job.language)) {
    given.add(job.language);
    ready = false;
    worker.postMessage({ type: "language", language: job.language, rules: job.rules } satisfies HighlightRequest);
    return;
  }
  queue.shift();
  sequence += 1;
  current = { id: sequence, job, limit: setTimeout(expired, HIGHLIGHT_TIME_MAX_MS) };
  worker.postMessage({
    type: "code",
    id: sequence,
    code: job.code,
    language: job.language,
  } satisfies HighlightRequest);
}

function receive(data: unknown): void {
  const reply = parseHighlightReply(data);
  if (reply === null) {
    return;
  }
  if (reply.type === "ready") {
    ready = true;
  } else if (current !== null && reply.id === current.id) {
    clearTimeout(current.limit);
    const { job } = current;
    current = null;
    job.settle(reply.lines);
  }
  next();
}

function start(): void {
  try {
    worker = new Worker(new URL("./highlight-worker.ts", import.meta.url), { type: "module", name: "highlight" });
  } catch {
    giveUp();
    return;
  }
  worker.onmessage = (event: MessageEvent<unknown>) => receive(event.data);
  // A worker that cannot be loaded reports only here; one that runs catches what a block sets off itself.
  worker.onerror = giveUp;
}

// The block took too long: it stays plain, and a new worker takes the rest, if anything is waiting.
function expired(): void {
  drop();
  if (queue.length > 0) {
    start();
  }
}

// The lines of a code block with their colors; null: the block stays plain. Fails only if the rules of the language do
// not load.
export async function highlight(code: string, language: CodeLanguage): Promise<CodeLine[] | null> {
  if (code.length > HIGHLIGHT_LENGTH_MAX || unavailable || typeof Worker === "undefined") {
    return null;
  }
  const rules = await loadLanguage(language);
  if (unavailable) {
    return null;
  }
  return new Promise((settle) => {
    queue.push({ code, language, rules, settle });
    if (worker === null) {
      start();
    }
    next();
  });
}
