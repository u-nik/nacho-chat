import type { LanguageRegistration } from "shiki/core";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_TIME_MAX_MS } from "../constants/chat.ts";
import type { CodeLanguage } from "./code-language.ts";
import type { CodeLine } from "./highlight.ts";
import { loadLanguage } from "./highlight-languages.ts";
import { type HighlightRequest, parseHighlightReply } from "./highlight-protocol.ts";

// Has code highlighted without the page ever waiting for it (specification 3.7). A worker does it, one block after
// another, the latest first: it is the one somebody looks at. If one takes longer than HIGHLIGHT_TIME_MAX_MS, the worker
// is terminated, the block stays plain and a new worker takes the rest.

interface Job {
  code: string;
  language: CodeLanguage;
  rules: LanguageRegistration[];
  settle: (lines: CodeLine[] | null) => void;
  fail: (error: Error) => void;
}

// Text with such a character is stored in two bytes per character (WIDE_END in src/lib/highlight-worker.ts).
const WIDE = /[\u0100-\uffff]/;

// What is waiting for the worker, in the order of the requests; the last one is next.
const queue: Job[] = [];
let worker: Worker | null = null;
// The worker accepts requests: it has started and knows the languages it was given.
let ready = false;
// The languages this worker has been given, each on its own for narrow and for wide text.
const given = new Set<string>();
let sequence = 0;
// The block the worker is highlighting right now, and the timer that terminates it.
let current: { id: number; job: Job; limit: ReturnType<typeof setTimeout> } | null = null;

function stop(): void {
  worker?.terminate();
  worker = null;
  ready = false;
  given.clear();
  if (current !== null) {
    clearTimeout(current.limit);
    current = null;
  }
}

// The worker does not run: what waits for it stays plain, and the next block tries again.
function giveUp(reason: string): void {
  const waiting = queue.splice(0);
  if (current !== null) {
    waiting.push(current.job);
  }
  stop();
  for (const job of waiting) {
    job.fail(new Error(`The worker that highlights code does not run: ${reason}`));
  }
}

function next(): void {
  const job = queue.at(-1);
  if (worker === null || !ready || current !== null || job === undefined) {
    return;
  }
  // The rules of the language go first and on their own: taking them in does not count toward the block's time.
  const { language, code, rules } = job;
  // A wide block has narrow lines too: it needs both.
  for (const wide of WIDE.test(code) ? [false, true] : [false]) {
    const kind = wide ? `${language} wide` : language;
    if (!given.has(kind)) {
      given.add(kind);
      ready = false;
      worker.postMessage({ type: "language", language, wide, rules } satisfies HighlightRequest);
      return;
    }
  }
  queue.pop();
  sequence += 1;
  current = { id: sequence, job, limit: setTimeout(expired, HIGHLIGHT_TIME_MAX_MS) };
  worker.postMessage({ type: "code", id: sequence, code, language } satisfies HighlightRequest);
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
  } catch (error) {
    giveUp(String(error));
    return;
  }
  worker.onmessage = (event: MessageEvent<unknown>) => receive(event.data);
  // A worker that cannot be loaded reports only here, without a message; one that runs catches what a block sets off
  // itself.
  worker.onerror = (event) => giveUp(event.message || "it did not load");
}

// The block took too long: it stays plain, and a new worker takes the rest, if anything is waiting.
function expired(): void {
  const job = current?.job;
  stop();
  job?.settle(null);
  if (queue.length > 0) {
    start();
  }
}

// The lines of a code block with their colors; null: the block stays plain. Fails if the rules of the language or the
// worker do not load.
export async function highlight(code: string, language: CodeLanguage): Promise<CodeLine[] | null> {
  if (code.length > HIGHLIGHT_LENGTH_MAX || typeof Worker === "undefined") {
    return null;
  }
  const rules = await loadLanguage(language);
  return new Promise((settle, fail) => {
    queue.push({ code, language, rules, settle, fail });
    if (worker === null) {
      start();
    }
    next();
  });
}
