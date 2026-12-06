import { LIMITS } from "../constants/limits.ts";
import { type FileProblem, fileProblem } from "./files.ts";

// Eine Datei, die im Eingabefeld hängt und noch zu keiner Nachricht gehört.
export interface PendingAttachment {
  // Die Kennung im Client: Die des Servers gibt es erst nach dem Anmelden.
  localId: string;
  name: string;
  size: number;
  status: "uploading" | "ready" | "failed";
  // Der Anteil des Inhalts, der im Objektspeicher angekommen ist, von 0 bis 1.
  progress: number;
  fileId: string | null;
  // Woran der Upload scheiterte; null, solange er läuft oder gelungen ist.
  error: unknown;
}

// Was an einer Nachricht hängt, die unterwegs ist.
export interface OutgoingAttachment {
  id: string;
  name: string;
  size: number;
}

export type RefusalReason = FileProblem | "too_many";

export interface Refusal {
  name: string;
  reason: RefusalReason;
}

export interface Offer<T> {
  accepted: T[];
  refused: Refusal[];
}

// Wo Dateien hängen: am Eingabefeld einer Konversation oder eines Threads darin.
export function attachmentPlace(conversationId: string, threadRootId: string | null): string {
  return threadRootId === null ? conversationId : `${conversationId}:${threadRootId}`;
}

// Welche der angebotenen Dateien das Feld annimmt, das schon `count` hält. Abgelehnt wird nur, was auch der Server ablehnte: Leeres, zu Großes und alles über die Höchstzahl je Nachricht hinaus.
export function sortOffer<T extends { name: string; size: number }>(count: number, files: readonly T[]): Offer<T> {
  const offer: Offer<T> = { accepted: [], refused: [] };
  for (const file of files) {
    const problem = fileProblem(file.size);
    if (problem !== null) {
      offer.refused.push({ name: file.name, reason: problem });
    } else if (count + offer.accepted.length >= LIMITS.attachmentsPerMessage) {
      offer.refused.push({ name: file.name, reason: "too_many" });
    } else {
      offer.accepted.push(file);
    }
  }
  return offer;
}

export function started(localId: string, file: { name: string; size: number }): PendingAttachment {
  return { localId, name: file.name, size: file.size, status: "uploading", progress: 0, fileId: null, error: null };
}

function changed(
  list: readonly PendingAttachment[],
  localId: string,
  change: (entry: PendingAttachment) => PendingAttachment,
): PendingAttachment[] {
  return list.map((entry) => (entry.localId === localId ? change(entry) : entry));
}

// Der Server kennt die Datei jetzt; ihr Inhalt ist unterwegs.
export function withFileId(list: readonly PendingAttachment[], localId: string, fileId: string): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, fileId }));
}

// Der Fortschritt läuft nur vorwärts und nur, solange hochgeladen wird: Eine späte Meldung ändert nichts mehr.
export function withProgress(list: readonly PendingAttachment[], localId: string, share: number): PendingAttachment[] {
  return changed(list, localId, (entry) =>
    entry.status === "uploading"
      ? { ...entry, progress: Math.max(entry.progress, Math.min(Math.max(share, 0), 1)) }
      : entry,
  );
}

export function withReady(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, status: "ready", progress: 1, error: null }));
}

export function withFailure(list: readonly PendingAttachment[], localId: string, error: unknown): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, status: "failed", error }));
}

// Ein neuer Versuch beginnt von vorn, als neue Datei beim Server.
export function withRetry(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return changed(list, localId, (entry) => ({ ...entry, status: "uploading", progress: 0, fileId: null, error: null }));
}

export function withoutAttachment(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return list.filter((entry) => entry.localId !== localId);
}

// Ob eine Nachricht mit diesen Dateien hinausgehen kann: Jede ist hochgeladen. Eine gescheiterte hält auf, bis die Person sie wiederholt oder entfernt, damit keine Nachricht ohne die Datei hinausgeht, die sie tragen sollte.
export function allReady(list: readonly PendingAttachment[]): boolean {
  return list.every((entry) => entry.status === "ready");
}

// Was an die Nachricht geht, in der Reihenfolge des Anhängens.
export function outgoingAttachments(list: readonly PendingAttachment[]): OutgoingAttachment[] {
  return list.flatMap((entry) =>
    entry.status === "ready" && entry.fileId !== null ? [{ id: entry.fileId, name: entry.name, size: entry.size }] : [],
  );
}
