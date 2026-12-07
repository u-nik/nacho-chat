import { create } from "zustand";
import {
  type AttachmentConversation,
  type AttachmentPlace,
  conversationsWithAttachments,
  type PendingAttachment,
  type PlacedAttachments,
  placesWithBlocked,
  placesWithout,
  readyFiles,
} from "@/lib/attachments";

interface AttachmentStore {
  // Je Eingabefeld (`AttachmentPlace.key`), was dort hängt. Ein Feld ohne Dateien hat keinen Eintrag.
  places: Record<string, PlacedAttachments>;
  update: (place: AttachmentPlace, change: (list: PendingAttachment[]) => PendingAttachment[]) => void;
}

const NONE: PendingAttachment[] = [];

// Dateien an den Eingabefeldern: flüchtig und im Speicher des Tabs, denn ein Upload läuft weiter, während die Person eine andere Konversation ansieht. Das Neuladen der Seite überstehen sie nicht; was dann beim Server liegt, räumt er nach einem Tag ab.
export const useAttachmentStore = create<AttachmentStore>((set) => ({
  places: {},
  update: (place, change) =>
    set((state) => {
      const next = change(state.places[place.key]?.items ?? NONE);
      if (next.length === 0) {
        const { [place.key]: _gone, ...rest } = state.places;
        return { places: rest };
      }
      return { places: { ...state.places, [place.key]: { ...place, items: next } } };
    }),
}));

export function attachmentsAt(place: AttachmentPlace): PendingAttachment[] {
  return useAttachmentStore.getState().places[place.key]?.items ?? NONE;
}

// Ob irgendwo eine Datei hängt: Ein Neuladen der Seite nähme sie weg.
export function hasPendingAttachments(): boolean {
  return Object.keys(useAttachmentStore.getState().places).length > 0;
}

// Die Konversationen, an denen gerade Dateien hängen.
export function attachmentConversations(): AttachmentConversation[] {
  return conversationsWithAttachments(useAttachmentStore.getState().places);
}

// Die Datei an einem Eingabefeld dieses Tabs, die der Server unter dieser Kennung kennt.
export function pendingAttachment(fileId: string): PendingAttachment | undefined {
  for (const place of Object.values(useAttachmentStore.getState().places)) {
    const found = place.items.find((item) => item.fileId === fileId);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

// Markiert eine Datei am Eingabefeld als blockiert, wenn sie dort noch hängt.
export function markBlocked(fileId: string): void {
  const { places } = useAttachmentStore.getState();
  const next = placesWithBlocked(places, fileId);
  if (next !== places) {
    useAttachmentStore.setState({ places: { ...next } });
  }
}

// Die hochgeladenen Dateien an den Eingabefeldern, die noch als bereit gelten.
export function pendingReadyFiles(): { spaceId: string; fileId: string }[] {
  return readyFiles(useAttachmentStore.getState().places);
}

// Verwirft die Dateien einer Konversation und ihrer Threads und bricht ihre Uploads ab: Ein Eingabefeld, an dem sie hingen, gibt es dort nicht mehr.
export function discardAttachments(conversationId: string): void {
  const { places, dropped } = placesWithout(useAttachmentStore.getState().places, conversationId);
  for (const entry of dropped) {
    runningUploads.get(entry.localId)?.abort.abort();
    runningUploads.delete(entry.localId);
  }
  useAttachmentStore.setState({ places });
}

interface Running {
  content: File;
  abort: AbortController;
}

// Der Inhalt einer Datei und der Abbruch ihres Uploads, je Kennung im Client: nichts, was React zeichnet.
export const runningUploads = new Map<string, Running>();
