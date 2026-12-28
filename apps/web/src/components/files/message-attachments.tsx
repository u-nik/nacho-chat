import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";
import { AttachmentCard } from "./attachment-card";
import { AttachmentImage } from "./attachment-image";
import { AttachmentMedia } from "./attachment-media";

interface MessageAttachmentsProps {
  attachments: readonly FileAttachment[];
  // Set for whoever may take a file off the message.
  onRemove: ((file: FileAttachment) => void) | null;
}

// The files of a message, in the order they were attached: a cleared image with a thumbnail appears as an image, audio
// and video that every browser plays as a player, everything else as a card, also an image without a thumbnail: one
// that nothing has scanned gets none unless the installation chose so.
export function MessageAttachments({ attachments, onRemove }: MessageAttachmentsProps) {
  const texts = useMessages().files;
  if (attachments.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-2 py-1" aria-label={texts.list} data-own-taps data-testid="message-attachments">
      {attachments.map((file) => {
        const remove = onRemove === null ? null : () => onRemove(file);
        // A server of the previous release leaves `media` out.
        return (
          <li key={file.id}>
            {file.status === "released" && file.url !== null && file.thumbnail !== null ? (
              <AttachmentImage file={file} url={file.url} thumbnail={file.thumbnail} onRemove={remove} />
            ) : file.status === "released" && file.url !== null && file.media != null ? (
              <AttachmentMedia file={file} url={file.url} media={file.media} onRemove={remove} />
            ) : (
              <AttachmentCard file={file} onRemove={remove} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
