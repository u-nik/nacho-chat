import { create } from "zustand";
import type { PendingAttachment } from "@/lib/attachments";

interface AttachmentStore {
  // Je Eingabefeld (`attachmentPlace`), was dort hängt. Ein Feld ohne Dateien hat keinen Eintrag.
  places: Record<string, PendingAttachment[]>;
  update: (place: string, change: (list: PendingAttachment[]) => PendingAttachment[]) => void;
}

const NONE: PendingAttachment[] = [];

// Dateien an den Eingabefeldern: flüchtig und im Speicher des Tabs, denn ein Upload läuft weiter, während die Person eine andere Konversation ansieht. Das Neuladen der Seite überstehen sie nicht; was dann beim Server liegt, räumt er nach einem Tag ab.
export const useAttachmentStore = create<AttachmentStore>((set) => ({
  places: {},
  update: (place, change) =>
    set((state) => {
      const current = state.places[place] ?? NONE;
      const next = change(current);
      if (next.length === 0) {
        const { [place]: _gone, ...rest } = state.places;
        return { places: rest };
      }
      return { places: { ...state.places, [place]: next } };
    }),
}));

export function attachmentsAt(place: string): PendingAttachment[] {
  return useAttachmentStore.getState().places[place] ?? NONE;
}

// Ob irgendwo eine Datei hängt: Ein Neuladen der Seite nähme sie weg.
export function hasPendingAttachments(): boolean {
  return Object.keys(useAttachmentStore.getState().places).length > 0;
}

interface Running {
  content: File;
  abort: AbortController;
}

// Der Inhalt einer Datei und der Abbruch ihres Uploads, je Kennung im Client: nichts, was React zeichnet.
export const runningUploads = new Map<string, Running>();
