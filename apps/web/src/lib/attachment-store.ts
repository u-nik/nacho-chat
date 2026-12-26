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
  // Per composer (`AttachmentPlace.key`), what is attached there. A composer without files has no entry.
  places: Record<string, PlacedAttachments>;
  update: (place: AttachmentPlace, change: (list: PendingAttachment[]) => PendingAttachment[]) => void;
}

const NONE: PendingAttachment[] = [];

// Files on the composers: ephemeral and in the tab's memory, because an upload keeps running while the person looks at
// another conversation. They do not survive a page reload; whatever is on the server by then, the server cleans up
// after a day.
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

// Whether a file is attached anywhere: reloading the page would discard it.
export function hasPendingAttachments(): boolean {
  return Object.keys(useAttachmentStore.getState().places).length > 0;
}

// The conversations that currently have files attached.
export function attachmentConversations(): AttachmentConversation[] {
  return conversationsWithAttachments(useAttachmentStore.getState().places);
}

// The file on a composer of this tab that the server knows under this ID.
export function pendingAttachment(fileId: string): PendingAttachment | undefined {
  for (const place of Object.values(useAttachmentStore.getState().places)) {
    const found = place.items.find((item) => item.fileId === fileId);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

// Marks a file on the composer as blocked if it is still attached there.
export function markBlocked(fileId: string): void {
  const { places } = useAttachmentStore.getState();
  const next = placesWithBlocked(places, fileId);
  if (next !== places) {
    useAttachmentStore.setState({ places: { ...next } });
  }
}

// The uploaded files on the composers that still count as ready.
export function pendingReadyFiles(): { spaceId: string; fileId: string }[] {
  return readyFiles(useAttachmentStore.getState().places);
}

// Discards the files of a conversation and its threads and aborts their uploads: the composer they were attached to no
// longer exists there.
export function discardAttachments(conversationId: string): void {
  const { places, dropped } = placesWithout(useAttachmentStore.getState().places, conversationId);
  for (const entry of dropped) {
    runningUploads.get(entry.localId)?.abort.abort();
    runningUploads.delete(entry.localId);
  }
  useAttachmentStore.setState({ places });
}

// The same for one composer: its draft was deleted.
export function discardAttachmentsAt(key: string): void {
  const { [key]: dropped, ...places } = useAttachmentStore.getState().places;
  if (dropped === undefined) {
    return;
  }
  for (const entry of dropped.items) {
    runningUploads.get(entry.localId)?.abort.abort();
    runningUploads.delete(entry.localId);
  }
  useAttachmentStore.setState({ places });
}

interface Running {
  content: File;
  abort: AbortController;
}

// A file's content and the abort of its upload, per client ID: nothing that React draws.
export const runningUploads = new Map<string, Running>();
