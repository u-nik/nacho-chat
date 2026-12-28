import { TriangleAlert } from "lucide-react";
import { previewBox } from "@/lib/files";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";
import { FileMenu } from "./file-menu";

interface AttachmentImageProps {
  file: FileAttachment;
  // The address of the content and the thumbnail: only a cleared file has both.
  url: string;
  thumbnail: NonNullable<FileAttachment["thumbnail"]>;
  // Set for whoever may take the file off its message.
  onRemove: (() => void) | null;
}

// With the mouse, the menu appears over the image while the pointer is on it, like the toolbar of a message; with the
// keyboard when it has focus. Without a mouse it is always shown.
const MENU = cn(
  "absolute top-2 right-2",
  "pointer-fine:pointer-events-none pointer-fine:opacity-0",
  "pointer-fine:group-hover/image:pointer-events-auto pointer-fine:group-hover/image:opacity-100",
  "pointer-fine:group-focus-within/image:pointer-events-auto pointer-fine:group-focus-within/image:opacity-100",
  "pointer-fine:has-[[data-state=open]]:pointer-events-auto pointer-fine:has-[[data-state=open]]:opacity-100",
);

// An image in the history: the thumbnail that the server computed. A click opens the original in a new tab; the address
// leads through the API, which first checks who is asking. One that nothing has scanned has a thumbnail only where the
// installation chose so (specification 3.11), and says so, as a card does.
export function AttachmentImage({ file, url, thumbnail, onRemove }: AttachmentImageProps) {
  const texts = useMessages();
  const box = previewBox(thumbnail.width, thumbnail.height);
  const image = (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "block w-fit max-w-full overflow-hidden border border-border",
        file.unscanned ? "rounded-control" : "rounded-surface",
      )}
      title={file.name}
      data-testid="attachment-image"
      data-file-id={file.id}
      data-unscanned={file.unscanned}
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
  // The menu sits next to the link, not in it: a button inside a link would be both.
  const shown =
    onRemove === null ? (
      image
    ) : (
      <div className="group/image relative w-fit max-w-full">
        {image}
        <div className={MENU}>
          <FileMenu file={file} onRemove={onRemove} />
        </div>
      </div>
    );
  if (!file.unscanned) {
    return shown;
  }
  return (
    <div className="flex w-fit max-w-full flex-col gap-2 rounded-surface border border-warning bg-warning/10 p-2">
      {shown}
      <p className="flex items-center gap-2 text-caption" data-testid="image-notice">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
        {texts.files.unscanned}
      </p>
    </div>
  );
}
