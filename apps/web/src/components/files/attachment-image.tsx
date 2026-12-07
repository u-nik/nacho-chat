import { previewBox } from "@/lib/files";
import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";

interface AttachmentImageProps {
  file: FileAttachment;
  // Die Adresse des Inhalts und das Vorschaubild: Beides hat nur eine freigegebene Datei.
  url: string;
  thumbnail: NonNullable<FileAttachment["thumbnail"]>;
}

// Ein Bild im Verlauf: das Vorschaubild, das der Server gerechnet hat. Ein Klick öffnet das Original in einem neuen Tab; die Adresse führt über die API, die erst prüft, wer fragt.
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
      {/* Breite und Höhe stehen fest, bevor das Bild geladen ist: Der Verlauf springt nicht. */}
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
