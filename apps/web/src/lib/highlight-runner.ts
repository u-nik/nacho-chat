import type { LanguageRegistration } from "shiki/core";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_TIME_MAX_MS } from "../constants/chat.ts";
import type { CodeLanguage } from "./code-language.ts";
import type { CodeLine } from "./highlight.ts";
import { loadLanguage } from "./highlight-languages.ts";
import { type HighlightRequest, parseHighlightReply } from "./highlight-protocol.ts";
import { isWide } from "./wide-text.ts";
import { workerJobs } from "./worker-jobs.ts";

interface Block {
  code: string;
  language: CodeLanguage;
  rules: LanguageRegistration[];
}

// The languages the worker has been given, each on its own for narrow and for wide text.
const given = new Set<string>();

// Has code highlighted by a worker (specification 3.7). A block that takes longer than HIGHLIGHT_TIME_MAX_MS stays
// plain.
const run = workerJobs<Block, CodeLine[]>({
  task: "highlights code",
  timeMaxMs: HIGHLIGHT_TIME_MAX_MS,
  start: () => new Worker(new URL("./highlight-worker.ts", import.meta.url), { type: "module", name: "highlight" }),
  reply: (data) => {
    const reply = parseHighlightReply(data);
    return reply?.type === "highlighted" ? { type: "done", id: reply.id, result: reply.lines } : reply;
  },
  needs: ({ code, language, rules }) => {
    // The short lines of a wide block are stored narrow: it needs both.
    for (const wide of isWide(code) ? [false, true] : [false]) {
      const kind = wide ? `${language} wide` : language;
      if (!given.has(kind)) {
        given.add(kind);
        return { type: "language", language, wide, rules } satisfies HighlightRequest;
      }
    }
    return null;
  },
  request: (id, { code, language }) => ({ type: "code", id, code, language }) satisfies HighlightRequest,
  stopped: () => given.clear(),
});

// The lines of a code block with their colors; null: the block stays plain. Fails if the rules of the language or the
// worker do not load.
export async function highlight(code: string, language: CodeLanguage): Promise<CodeLine[] | null> {
  if (code.length > HIGHLIGHT_LENGTH_MAX || typeof Worker === "undefined") {
    return null;
  }
  return await run({ code, language, rules: await loadLanguage(language) });
}
