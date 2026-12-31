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
import type { MediaHint } from "@/lib/media";
import { readMediaHint } from "@/lib/media-hint";

const NONE: PendingAttachment[] = [];

// A rejection in the list above the field: the same name can be rejected twice.
export type ShownRefusal = Refusal & { id: string };

export interface Attachments {
  items: PendingAttachment[];
  // Every file is uploaded: the message can go out with them.
  ready: boolean;
  // What the field did not accept the last time files were attached.
  refused: ShownRefusal[];
  dismissRefused: () => void;
  // `media`: what is known about the files already, as about a clip; the others are asked. False if the field did not
  // take all of them.
  add: (files: readonly File[], media?: MediaHint | null) => boolean;
  retry: (localId: string) => void;
  remove: (localId: string) => void;
  // Hands the files over to a message: afterwards they are no longer attached to the field.
  take: () => OutgoingAttachment[];
}

// The files on the composer of a conversation or a thread: register, upload to object storage, confirm. The state lives
// in the store and not here, so that an upload keeps running while the person looks at another conversation.
// `textOnly`: the next message takes none.
export function useAttachments(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null,
  textOnly: boolean,
): Attachments {
  const place = attachmentPlace(spaceId, conversationId, threadRootId);
  const items = useAttachmentStore((state) => state.places[place.key]?.items ?? NONE);
  const update = useAttachmentStore((state) => state.update);
  const [refused, setRefused] = useState<ShownRefusal[]>([]);

  const announce = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/files");
  const confirm = $api.useMutation("put", "/api/v1/spaces/{spaceId}/files/{fileId}/completion");
  const takeBack = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/files/{fileId}");

  // Whatever is on the server and no longer needed. If the call fails, the server cleans up the file itself after one
  // day: the person misses nothing.
  const discard = (fileId: string) => {
    takeBack.mutate({ params: { path: { spaceId, fileId } } });
  };

  // Runs to the end even if the field is no longer shown: it writes only to the store.
  const upload = async (localId: string, content: File, known: MediaHint | null | undefined) => {
    const abort = new AbortController();
    runningUploads.set(localId, { content, abort, media: known });
    try {
      const media = known === undefined ? await readMediaHint(content) : known;
      if (abort.signal.aborted) {
        return;
      }
      runningUploads.set(localId, { content, abort, media });
      const { file, upload: target } = await announce.mutateAsync({
        params: { path: { spaceId, conversationId } },
        body: { name: content.name, size: content.size, ...(media !== null && { media }) },
      });
      if (abort.signal.aborted) {
        // Removed while the registration was on its way.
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
    add: (files, media) => {
      const offer = sortOffer(attachmentsAt(place).length, files, textOnly);
      setRefused(offer.refused.map((entry) => ({ ...entry, id: crypto.randomUUID() })));
      for (const content of offer.accepted) {
        const localId = crypto.randomUUID();
        update(place, (list) => [...list, started(localId, content)]);
        void upload(localId, content, media);
      }
      return offer.refused.length === 0;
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
      void upload(localId, running.content, running.media);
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
