import {
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_SYNC_LENGTH,
  MARKDOWN_TIME_MAX_MS,
  MARKDOWN_WORKER_STALL_MS,
} from "../constants/chat.ts";
import { parseReadReply, type ReadRequest } from "./markdown-protocol.ts";
import { knownReading, PLAIN, type Reading, readMarkdown, remember } from "./markdown-syntax.ts";

// Liest die Texte anderer, bevor die Darstellung sie zeigt, mit Zeitgrenze (Spezifikation 3.7). Kurze liest die Seite sofort selbst: Auch ein mit Absicht gebauter kostet dort nur Millisekunden. Längere liest ein Worker, einer nach dem anderen. Braucht er für einen länger als MARKDOWN_TIME_MAX_MS, steht der Text als Text da; steckt er fest, wird er beendet und ein neuer liest den Rest. Lässt sich kein Worker starten, steht jeder lange Text als Text da.

const listeners = new Set<() => void>();
// Was der Worker zu langen Texten gesagt hat. Getrennt von dem, was die Seite selbst liest (readMarkdown): Ein Urteil wegen der Zeitgrenze gilt nur der Darstellung, nicht der Frage, wo in einem Text Code steht. Sonst nähme das Bearbeiten einer solchen Nachricht Kennungen im Code für Mentions, das Speichern aber nicht.
const verdicts = new Map<string, Reading>();
// Was auf den Worker wartet, in der Reihenfolge der Bitten.
const queue: string[] = [];
let worker: Worker | null = null;
// Der Worker hat sich warmgelesen und nimmt Texte an.
let ready = false;
let unavailable = false;
let sequence = 0;
// Der Text, den der Worker gerade liest, und die Uhr, die ihn beendet, wenn er feststeckt.
let current: { id: number; text: string; stall: ReturnType<typeof setTimeout> } | null = null;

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
      current = { id: sequence, text, stall: setTimeout(stalled, MARKDOWN_WORKER_STALL_MS) };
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
    const { text } = current;
    current = null;
    settle(text, reply.ms > MARKDOWN_TIME_MAX_MS ? PLAIN : reply.reading);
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
  // Ein Worker, der sich nicht laden lässt, meldet sich nur hier; einer, der läuft, fängt die Fehler des Parsers selbst.
  worker.onerror = () => {
    if (current !== null) {
      clearTimeout(current.stall);
      settle(current.text, PLAIN);
      current = null;
    }
    giveUp();
  };
}

// Der Worker steckt in einem Text fest: Der Text steht als Text da, und ein neuer Worker liest den Rest.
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

// Was zu einem Text jetzt schon feststeht: kurze Texte liest die Seite dafür sofort. undefined, solange ein langer auf den Worker wartet (requestReading).
export function readingNow(text: string): Reading | undefined {
  if (text.length <= MARKDOWN_SYNC_LENGTH || text.length > MARKDOWN_LENGTH_MAX) {
    return readMarkdown(text);
  }
  return verdicts.get(text) ?? knownReading(text);
}

// Ob die Darstellung einen Text als Markdown zeigen darf; undefined, solange ein langer auf den Worker wartet. Nur das Urteil, nicht das gelesene Objekt: Das entsteht neu, sobald der Speicher es verdrängt hat, und wer es über useSyncExternalStore liest, sähe dann bei jedem Rendern einen neuen Stand und renderte ohne Ende.
export function markdownNow(text: string): boolean | undefined {
  return readingNow(text)?.markdown;
}

// Bittet den Worker, einen langen Text zu lesen; wer zuhört (subscribeReadings), erfährt, wenn er gelesen ist.
export function requestReading(text: string): void {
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

export function subscribeReadings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
