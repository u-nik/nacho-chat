import type { MentionPick } from "./mentions.ts";
import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage.ts";

// Was im Eingabefeld steht, und wen oder welchen Channel die Person darin aus einer Auswahlliste eingesetzt hat: Ohne die Auswahl wäre ein Name nach dem Neuladen nur noch Text.
export interface Draft {
  text: string;
  picks: MentionPick[];
}

// Wo ein Entwurf hingehört: in das Eingabefeld einer Konversation oder eines Threads darin.
export type DraftPlace = string | { conversationId: string; threadRootId: string };

function draftKey(place: DraftPlace): `draft:${string}` {
  return typeof place === "string" ? `draft:${place}` : `draft:${place.conversationId}:${place.threadRootId}`;
}

const EMPTY: Draft = { text: "", picks: [] };

function isPick(value: unknown): value is MentionPick {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { kind, id, name } = value as Record<string, unknown>;
  return (kind === "member" || kind === "channel") && typeof id === "string" && typeof name === "string";
}

// Ein Entwurf je Eingabefeld, am Gerät und je Account; er übersteht den Wechsel der Konversation und das Neuladen. Bis M2 lag hier der reine Text; so ein Eintrag gilt weiter.
export function readDraft(accountId: string, place: DraftPlace): Draft {
  const stored = readAccountValue(accountId, draftKey(place));
  if (stored === null) {
    return EMPTY;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const { text, picks } = value as Record<string, unknown>;
      if (typeof text === "string" && Array.isArray(picks)) {
        return { text, picks: picks.filter(isPick) };
      }
    }
  } catch {
    // Kein JSON: der reine Text eines älteren Stands.
  }
  return { text: stored, picks: [] };
}

// Ein leeres Feld hinterlässt keinen Eintrag.
export function writeDraft(accountId: string, place: DraftPlace, draft: Draft): void {
  if (draft.text === "") {
    removeAccountValue(accountId, draftKey(place));
  } else {
    writeAccountValue(accountId, draftKey(place), JSON.stringify({ text: draft.text, picks: draft.picks }));
  }
}
