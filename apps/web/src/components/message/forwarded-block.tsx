import { Paperclip, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar } from "@/components/account/avatar";
import { MessageAttachments } from "@/components/files/message-attachments";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { formatDateTime, formatMoment } from "@/lib/format";
import { externalSpaceOf } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { ForwardedMessage, Space } from "@/types";
import { MessageBody } from "./message-body";
import { MessageLabel } from "./message-label";
import { ViaMark } from "./via-mark";

interface ForwardedBlockProps {
  forwarded: ForwardedMessage;
  space: Space;
  // Where the original stands, below the copy.
  place?: ReactNode;
  // In a search match and in the dialog: only the beginning of a long text, and the files by their names.
  brief?: boolean;
  // Words that the rendering highlights: the matches of a search.
  matches?: readonly string[];
}

const NO_MATCHES: readonly string[] = [];

// The copy of a message inside the one that forwards it (specification 3.32): who wrote the original and when, its text
// and files. Once the original is deleted, only author and time are left.
export function ForwardedBlock({
  forwarded,
  space,
  place = null,
  brief = false,
  matches = NO_MATCHES,
}: ForwardedBlockProps) {
  const messages = useMessages();
  const texts = messages.forward;
  const locale = useLocale();
  const { author, attachments, withheld } = forwarded;
  const name = forwarded.authorName || messages.members.deletedAccount;
  const shown = !forwarded.originalDeleted;
  return (
    <article
      className="my-1 flex w-fit min-w-0 max-w-full flex-col gap-1 rounded-surface border border-border bg-surface px-3 py-2"
      aria-label={texts.block({ author: name })}
      data-testid="forwarded"
      data-original-deleted={forwarded.originalDeleted}
    >
      {/* Room for the finger that reaches around the author, so that it ends above the text. */}
      <p className="flex min-w-0 items-center gap-2 pointer-coarse:mb-2">
        {author === null ? (
          <>
            {/* Somebody of another Space has no profile here: the name stands for the tone. */}
            <Avatar id={name} name={forwarded.authorName} src={null} size="xs" />
            <span className="truncate text-label font-semibold" data-testid="forwarded-author">
              {name}
            </span>
          </>
        ) : (
          <>
            <MemberPicture member={author} size="xs" />
            <MemberName member={author} className="text-label font-semibold" testId="forwarded-author" />
            <BotBadge kind={author.kind} />
            <GuestMark guest={author.guest} />
            <ExternalMark space={externalSpaceOf(author)} />
            <ImportedMark kind={author.kind} />
          </>
        )}
        <MessageLabel label={forwarded.label} />
        <ViaMark via={forwarded.via} />
        <time
          dateTime={forwarded.createdAt}
          title={formatDateTime(locale, forwarded.createdAt)}
          className="shrink-0 text-caption text-muted"
          data-testid="forwarded-time"
        >
          {formatMoment(locale, forwarded.createdAt)}
        </time>
      </p>
      {!shown && (
        <p className="flex min-h-6 items-center gap-2 text-caption text-muted" data-testid="forwarded-deleted">
          <Trash2 aria-hidden="true" className="size-4 shrink-0" />
          {texts.originalDeleted}
        </p>
      )}
      {shown && forwarded.body !== "" && (
        <MessageBody
          body={forwarded.body}
          space={space}
          mentions={forwarded.mentions}
          groupMentions={forwarded.groupMentions}
          customEmoji={forwarded.customEmoji}
          matches={matches}
          inSentence={forwarded.kind === "action"}
          {...(brief ? { className: "max-h-48 overflow-hidden" } : {})}
        />
      )}
      {shown && !brief && <MessageAttachments attachments={attachments} onRemove={null} />}
      {shown && (withheld.length > 0 || (brief && attachments.length > 0)) && (
        <ul className="flex flex-col gap-1" aria-label={messages.files.list} data-testid="forwarded-files">
          {brief &&
            attachments.map((file) => (
              <li key={file.id} className="flex min-w-0 items-center gap-2 text-caption text-muted">
                <Paperclip aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate" data-testid="forwarded-file">
                  {file.name}
                </span>
              </li>
            ))}
          {withheld.map((file, index) => {
            // Two files may have the same name; the list of a copy never changes its order.
            const key = `${index}`;
            return (
              <li
                key={key}
                className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-muted"
                data-testid="forwarded-withheld"
                data-reason={file.reason}
              >
                <Paperclip aria-hidden="true" className="size-4 shrink-0" />
                <span className="wrap-anywhere text-foreground">{file.name}</span>
                <span>{texts.withheld[file.reason] ?? texts.withheld.lost}</span>
              </li>
            );
          })}
        </ul>
      )}
      {shown && place}
    </article>
  );
}
