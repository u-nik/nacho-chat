import { Link, useSearch } from "@tanstack/react-router";
import { File as FileIcon, MessageSquare, TriangleAlert } from "lucide-react";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { buttonVariants } from "@/components/ui/button";
import { keptDirects } from "@/lib/directs";
import { downloadUrl, fileExtension, formatFileSize } from "@/lib/files";
import { formatDateTime, formatRecent } from "@/lib/format";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { ConversationFile, Space } from "@/types";

interface FileRowProps {
  space: Space;
  conversationId: string;
  entry: ConversationFile;
  // Whether the column of the files stays open beside the message.
  staysOpen: boolean;
}

// A file in the list of its conversation: a thumbnail or an icon, name, kind, size, who sent it and when. A picture, audio
// or video opens in a new tab, everything else is downloaded; the button beside it leads to its message.
export function FileRow({ space, conversationId, entry, staysOpen }: FileRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const search = useSearch({ strict: false });
  const { file, author } = entry;
  const extension = fileExtension(file.name);
  const size = formatFileSize(locale, file.size);
  // The server hands these out to be shown or played in place (specification 5.10). One of the previous release leaves
  // `media` out.
  const opens = file.thumbnail !== null || file.media != null;
  const action = opens ? messages.files.open({ name: file.name }) : messages.files.download({ name: file.name });
  const address = file.url === null || opens ? file.url : downloadUrl(file.url);
  const showMessage = messages.conversationFiles.showMessage({ name: file.name });
  return (
    <li
      className="flex min-w-0 items-center gap-1 px-4 py-1 md:px-6"
      data-testid="file-row"
      data-file-id={file.id}
      data-message-id={entry.messageId}
      data-name={file.name}
    >
      {/* A new tab: if the API answers with an error instead of the file, the application stays where it is. */}
      <a
        href={address ?? undefined}
        target="_blank"
        rel="noopener noreferrer"
        title={action}
        className="-mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-control px-2 py-2 hover:bg-surface-raised"
        data-testid="file-link"
      >
        {file.thumbnail === null ? (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-surface-raised">
            <FileIcon aria-hidden="true" className="size-4 text-muted" />
          </span>
        ) : (
          <img
            src={file.thumbnail.url}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-10 shrink-0 rounded-control border border-border object-cover"
            data-testid="file-thumbnail"
          />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-label" data-testid="file-name">
            {file.name}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-caption text-muted">
            <span data-testid="file-size">{extension === null ? size : `${extension} · ${size}`}</span>
            {file.unscanned && (
              <span className="flex items-center gap-1 text-foreground" data-testid="file-unscanned">
                <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
                {messages.files.unscanned}
              </span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
            <span className="truncate" data-testid="file-author">
              {memberLabel(author, messages.members.deletedAccount)}
            </span>
            <BotBadge kind={author.kind} />
            <GuestMark guest={author.guest} />
            <ExternalMark space={externalSpaceOf(author)} />
            <ImportedMark kind={author.kind} />
            <time dateTime={entry.sentAt} title={formatDateTime(locale, entry.sentAt)} className="shrink-0">
              {formatRecent(locale, entry.sentAt, new Date())}
            </time>
          </span>
          <span className="sr-only">
            {action} {messages.message.newTab}
          </span>
        </span>
      </a>
      <Link
        to="/s/$slug/c/$conversationId/m/$messageId"
        params={{ slug: space.slug, conversationId, messageId: entry.messageId }}
        search={{ ...keptDirects(search), ...(staysOpen ? { files: true } : {}) }}
        aria-label={showMessage}
        title={showMessage}
        className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "shrink-0 text-muted hover:text-foreground")}
        data-testid="file-message"
      >
        <MessageSquare aria-hidden="true" />
      </Link>
    </li>
  );
}
