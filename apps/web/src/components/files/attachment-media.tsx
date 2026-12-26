import type { FileAttachment } from "@/types";
import { DownloadLink } from "./download-link";
import { FileMenu } from "./file-menu";
import { MediaPlayer } from "./media-player";

interface AttachmentMediaProps {
  file: FileAttachment;
  // The address of the content and what plays there: only a cleared file has both.
  url: string;
  media: NonNullable<FileAttachment["media"]>;
  // Set for whoever may take the file off its message.
  onRemove: (() => void) | null;
}

// Audio or video in the history. The address leads through the API, which first checks who is asking.
export function AttachmentMedia({ file, url, media, onRemove }: AttachmentMediaProps) {
  return (
    <MediaPlayer
      name={file.name}
      src={url}
      kind={media.kind}
      durationMs={media.durationMs}
      width={media.width}
      height={media.height}
      fileId={file.id}
      actions={
        <>
          {/* The address itself plays in the browser. */}
          <DownloadLink name={file.name} url={`${url}?variant=download`} />
          {onRemove !== null && <FileMenu file={file} onRemove={onRemove} />}
        </>
      }
    />
  );
}
