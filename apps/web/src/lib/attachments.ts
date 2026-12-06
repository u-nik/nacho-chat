import { LIMITS } from "../constants/limits.ts";
import { type FileProblem, fileProblem } from "./files.ts";

// Eine Datei, die im Eingabefeld hängt und noch zu keiner Nachricht gehört.
export interface PendingAttachment {
  // Die Kennung im Client: Die des Servers gibt es erst nach dem Anmelden.
  localId: string;
  name: string;
  size: number;
  // "blocked": Der Virenscan hat darin Schadsoftware gefunden, bevor sie gesendet war.
  status: "uploading" | "ready" | "failed" | "blocked";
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

// Wo Dateien hängen: am Eingabefeld einer Konversation oder eines Threads darin. `key` trennt die Felder.
export interface AttachmentPlace {
  key: string;
  spaceId: string;
  conversationId: string;
}

export function attachmentPlace(spaceId: string, conversationId: string, threadRootId: string | null): AttachmentPlace {
  return { key: threadRootId === null ? conversationId : `${conversationId}:${threadRootId}`, spaceId, conversationId };
}

// Die Dateien an einem Eingabefeld.
export interface PlacedAttachments extends AttachmentPlace {
  items: PendingAttachment[];
}

export type AttachmentConversation = Pick<AttachmentPlace, "spaceId" | "conversationId">;

// Die Konversationen, an deren Eingabefeldern (auch denen ihrer Threads) Dateien hängen, jede einmal.
export function conversationsWithAttachments(
  places: Readonly<Record<string, PlacedAttachments>>,
): AttachmentConversation[] {
  const found = new Map<string, AttachmentConversation>();
  for (const { spaceId, conversationId } of Object.values(places)) {
    if (!found.has(conversationId)) {
      found.set(conversationId, { spaceId, conversationId });
    }
  }
  return [...found.values()];
}

// Die Eingabefelder ohne die einer Konversation und ihrer Threads, dazu die Dateien, die damit wegfallen.
export function placesWithout(
  places: Readonly<Record<string, PlacedAttachments>>,
  conversationId: string,
): { places: Record<string, PlacedAttachments>; dropped: PendingAttachment[] } {
  const kept: Record<string, PlacedAttachments> = {};
  const dropped: PendingAttachment[] = [];
  for (const [key, place] of Object.entries(places)) {
    if (place.conversationId === conversationId) {
      dropped.push(...place.items);
    } else {
      kept[key] = place;
    }
  }
  return { places: kept, dropped };
}

// Ob eine Konversation, wie die Person sie kennt, ein Eingabefeld hat: Sie gehört ihr an, und archiviert ist sie nicht. Ohne Eintrag (gelöscht, verlassen, entfernt) hat sie keins.
export function takesAttachments(
  conversation: { membership: object | null; archivedAt: string | null } | undefined,
): boolean {
  return conversation !== undefined && conversation.membership !== null && conversation.archivedAt === null;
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

// Das Event zur Sperre kann vor der Antwort auf die Bestätigung eintreffen: Was blockiert ist, bleibt es.
export function withReady(list: readonly PendingAttachment[], localId: string): PendingAttachment[] {
  return changed(list, localId, (entry) =>
    entry.status === "blocked" ? entry : { ...entry, status: "ready", progress: 1, error: null },
  );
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

// Die Eingabefelder, nachdem der Virenscan diese Datei blockiert hat; dieselben, wenn sie an keinem hängt.
export function placesWithBlocked(
  places: Readonly<Record<string, PlacedAttachments>>,
  fileId: string,
): Readonly<Record<string, PlacedAttachments>> {
  let next: Readonly<Record<string, PlacedAttachments>> = places;
  for (const [key, place] of Object.entries(places)) {
    if (place.items.some((entry) => entry.fileId === fileId)) {
      const items = place.items.map(
        (entry): PendingAttachment =>
          entry.fileId === fileId ? { ...entry, status: "blocked", progress: 1, error: null } : entry,
      );
      next = { ...next, [key]: { ...place, items } };
    }
  }
  return next;
}

// Die hochgeladenen Dateien an den Eingabefeldern, die noch als bereit gelten: Fiel ein `file.blocked` in einen Abriss der Verbindung, wüsste sonst niemand, dass eine davon blockiert ist.
export function readyFiles(places: Readonly<Record<string, PlacedAttachments>>): { spaceId: string; fileId: string }[] {
  return Object.values(places).flatMap(({ spaceId, items }) =>
    items.flatMap((entry) =>
      entry.status === "ready" && entry.fileId !== null ? [{ spaceId, fileId: entry.fileId }] : [],
    ),
  );
}

// Ob eine Nachricht mit diesen Dateien hinausgehen kann: Jede ist hochgeladen. Eine gescheiterte hält auf, bis die Person sie wiederholt oder entfernt, damit keine Nachricht ohne die Datei hinausgeht, die sie tragen sollte; eine blockierte, bis sie entfernt ist, damit niemand sonst sie zu sehen bekommt.
export function allReady(list: readonly PendingAttachment[]): boolean {
  return list.every((entry) => entry.status === "ready");
}

// Was an die Nachricht geht, in der Reihenfolge des Anhängens.
export function outgoingAttachments(list: readonly PendingAttachment[]): OutgoingAttachment[] {
  return list.flatMap((entry) =>
    entry.status === "ready" && entry.fileId !== null ? [{ id: entry.fileId, name: entry.name, size: entry.size }] : [],
  );
}
