import { useState } from "react";
import { $api } from "@/lib/api/client";
import { attachmentsAt, runningUploads, useAttachmentStore } from "@/lib/attachment-store";
import {
  allReady,
  attachmentPlace,
  type OutgoingAttachment,
  outgoingAttachments,
  type PendingAttachment,
  type Refusal,
  sortOffer,
  started,
  withFailure,
  withFileId,
  withoutAttachment,
  withProgress,
  withReady,
  withRetry,
} from "@/lib/attachments";
import { uploadFile } from "@/lib/files";

const NONE: PendingAttachment[] = [];

// Eine Ablehnung in der Liste über dem Feld: Derselbe Name kann zweimal abgelehnt sein.
export type ShownRefusal = Refusal & { id: string };

export interface Attachments {
  items: PendingAttachment[];
  // Jede Datei ist hochgeladen: Die Nachricht kann mit ihnen hinaus.
  ready: boolean;
  // Was das Feld beim letzten Anhängen nicht angenommen hat.
  refused: ShownRefusal[];
  dismissRefused: () => void;
  add: (files: readonly File[]) => void;
  retry: (localId: string) => void;
  remove: (localId: string) => void;
  // Übergibt die Dateien an eine Nachricht: Am Feld hängen sie danach nicht mehr.
  take: () => OutgoingAttachment[];
}

// Die Dateien am Eingabefeld einer Konversation oder eines Threads: anmelden, in den Objektspeicher laden, bestätigen. Der Stand liegt im Store und nicht hier, damit ein Upload weiterläuft, während die Person eine andere Konversation ansieht.
export function useAttachments(spaceId: string, conversationId: string, threadRootId: string | null): Attachments {
  const place = attachmentPlace(spaceId, conversationId, threadRootId);
  const items = useAttachmentStore((state) => state.places[place.key]?.items ?? NONE);
  const update = useAttachmentStore((state) => state.update);
  const [refused, setRefused] = useState<ShownRefusal[]>([]);

  const announce = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/files");
  const confirm = $api.useMutation("put", "/api/v1/spaces/{spaceId}/files/{fileId}/completion");
  const takeBack = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/files/{fileId}");

  // Was beim Server liegt und nicht mehr gebraucht wird. Scheitert der Aufruf, räumt der Server die Datei nach einem Tag selbst ab: Der Person fehlt nichts.
  const discard = (fileId: string) => {
    takeBack.mutate({ params: { path: { spaceId, fileId } } });
  };

  // Läuft zu Ende, auch wenn das Feld inzwischen nicht mehr gezeigt wird: Geschrieben wird nur in den Store.
  const upload = async (localId: string, content: File) => {
    const abort = new AbortController();
    runningUploads.set(localId, { content, abort });
    try {
      const { file, upload: target } = await announce.mutateAsync({
        params: { path: { spaceId, conversationId } },
        body: { name: content.name, size: content.size },
      });
      if (abort.signal.aborted) {
        // Entfernt, während die Anmeldung unterwegs war.
        discard(file.id);
        return;
      }
      update(place, (list) => withFileId(list, localId, file.id));
      await uploadFile(
        target,
        content,
        (share) => update(place, (list) => withProgress(list, localId, share)),
        abort.signal,
      );
      await confirm.mutateAsync({ params: { path: { spaceId, fileId: file.id } } });
      update(place, (list) => withReady(list, localId));
    } catch (error) {
      if (!abort.signal.aborted) {
        update(place, (list) => withFailure(list, localId, error));
      }
    }
  };

  return {
    items,
    ready: allReady(items),
    refused,
    dismissRefused: () => setRefused([]),
    add: (files) => {
      const offer = sortOffer(attachmentsAt(place).length, files);
      setRefused(offer.refused.map((entry) => ({ ...entry, id: crypto.randomUUID() })));
      for (const content of offer.accepted) {
        const localId = crypto.randomUUID();
        update(place, (list) => [...list, started(localId, content)]);
        void upload(localId, content);
      }
    },
    retry: (localId) => {
      const entry = attachmentsAt(place).find((candidate) => candidate.localId === localId);
      const running = runningUploads.get(localId);
      if (entry === undefined || running === undefined || entry.status !== "failed") {
        return;
      }
      if (entry.fileId !== null) {
        discard(entry.fileId);
      }
      update(place, (list) => withRetry(list, localId));
      void upload(localId, running.content);
    },
    remove: (localId) => {
      const entry = attachmentsAt(place).find((candidate) => candidate.localId === localId);
      runningUploads.get(localId)?.abort.abort();
      runningUploads.delete(localId);
      update(place, (list) => withoutAttachment(list, localId));
      if (entry !== undefined && entry.fileId !== null) {
        discard(entry.fileId);
      }
    },
    take: () => {
      const current = attachmentsAt(place);
      for (const entry of current) {
        runningUploads.delete(entry.localId);
      }
      update(place, () => []);
      return outgoingAttachments(current);
    },
  };
}
