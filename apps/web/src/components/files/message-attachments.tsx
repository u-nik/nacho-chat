import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";
import { AttachmentCard } from "./attachment-card";
import { AttachmentImage } from "./attachment-image";

interface MessageAttachmentsProps {
  attachments: readonly FileAttachment[];
}

// The files of a message, in the order they were attached: a cleared image with a thumbnail appears as an image,
// everything else as a card.
export function MessageAttachments({ attachments }: MessageAttachmentsProps) {
  const texts = useMessages().files;
  if (attachments.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-2 py-1" aria-label={texts.list} data-testid="message-attachments">
      {attachments.map((file) => (
        <li key={file.id}>
          {file.status === "released" && file.url !== null && file.thumbnail !== null ? (
            <AttachmentImage file={file} url={file.url} thumbnail={file.thumbnail} />
          ) : (
            <AttachmentCard file={file} />
          )}
        </li>
      ))}
    </ul>
  );
}
