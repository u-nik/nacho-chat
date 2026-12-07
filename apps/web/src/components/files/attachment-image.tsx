import { previewBox } from "@/lib/files";
import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";

interface AttachmentImageProps {
  file: FileAttachment;
  // The address of the content and the thumbnail: only a cleared file has both.
  url: string;
  thumbnail: NonNullable<FileAttachment["thumbnail"]>;
}

// An image in the history: the thumbnail that the server computed. A click opens the original in a new tab; the address
// leads through the API, which first checks who is asking.
export function AttachmentImage({ file, url, thumbnail }: AttachmentImageProps) {
  const texts = useMessages();
  const box = previewBox(thumbnail.width, thumbnail.height);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-fit max-w-full overflow-hidden rounded-surface border border-border"
      title={file.name}
      data-testid="attachment-image"
      data-file-id={file.id}
    >
      {/* Width and height are fixed before the image has loaded: the history does not jump. */}
      <img
        src={thumbnail.url}
        width={box.width}
        height={box.height}
        alt={file.name}
        loading="lazy"
        decoding="async"
        className="h-auto max-w-full"
      />
      <span className="sr-only">
        {texts.files.open(file.name)} {texts.message.newTab}
      </span>
    </a>
  );
}
