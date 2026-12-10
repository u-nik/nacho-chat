import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { previewBox } from "@/lib/files";
import { previewName } from "@/lib/link-previews";
import { useMessages } from "@/messages";
import type { LinkPreview } from "@/types";

interface LinkPreviewCardProps {
  preview: LinkPreview;
  // Removes the preview; null for whoever did not write the message.
  onRemove: (() => void) | null;
}

// What a link of a message leads to, as the server fetched it: the site, the title as a link, the description and the
// picture. The picture comes through the API, which first checks who is asking.
export function LinkPreviewCard({ preview, onRemove }: LinkPreviewCardProps) {
  const texts = useMessages();
  const name = previewName(preview);
  const box = preview.image === null ? null : previewBox(preview.image.width, preview.image.height);
  return (
    <article
      className="relative flex w-full max-w-md flex-col gap-2 rounded-surface border border-border border-l-4 bg-surface p-3"
      aria-label={texts.linkPreviews.label(name)}
      data-testid="link-preview"
      data-position={preview.position}
    >
      <div className="flex min-w-0 flex-col gap-1 pr-8">
        <span className="truncate text-caption text-muted" data-testid="link-preview-site">
          {preview.siteName || preview.host}
        </span>
        <a
          href={preview.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-label underline-offset-2 hover:underline"
          data-testid="link-preview-title"
        >
          {preview.title || preview.host}
          <span className="sr-only"> {texts.message.newTab}</span>
        </a>
        {preview.description !== "" && (
          <p className="text-caption" data-testid="link-preview-description">
            {preview.description}
          </p>
        )}
      </div>
      {preview.image !== null && box !== null && (
        <div className="w-fit max-w-full overflow-hidden rounded-control" data-testid="link-preview-image">
          {/* Width and height are fixed before the picture has loaded: the history does not jump. The title above names
          what it shows. */}
          <img
            src={preview.image.url}
            width={box.width}
            height={box.height}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-auto max-w-full"
          />
        </div>
      )}
      {onRemove !== null && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-1 right-1"
          aria-label={texts.linkPreviews.remove(name)}
          title={texts.linkPreviews.removeShort}
          onClick={onRemove}
          data-testid="link-preview-remove"
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </article>
  );
}
