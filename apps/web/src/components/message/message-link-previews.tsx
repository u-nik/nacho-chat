import { shownPreviews } from "@/lib/link-previews";
import { useMessages } from "@/messages";
import type { LinkPreview, Message } from "@/types";
import { LinkPreviewCard } from "./link-preview-card";

interface MessageLinkPreviewsProps {
  message: Message;
  // Removes a preview; null for whoever may not.
  onRemove: ((preview: LinkPreview) => void) | null;
}

// The previews of a message's links, in the order of the links. They appear once the server has fetched them.
export function MessageLinkPreviews({ message, onRemove }: MessageLinkPreviewsProps) {
  const texts = useMessages().linkPreviews;
  const previews = shownPreviews(message);
  if (previews.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-2 py-1" aria-label={texts.list} data-own-taps data-testid="message-link-previews">
      {previews.map((preview) => (
        <li key={`${preview.position}:${preview.url}`}>
          <LinkPreviewCard preview={preview} onRemove={onRemove === null ? null : () => onRemove(preview)} />
        </li>
      ))}
    </ul>
  );
}
