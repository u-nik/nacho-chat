import { Link, type LinkProps } from "@tanstack/react-router";
import { Copy, Pencil, Trash2 } from "lucide-react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { Button, buttonVariants } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { requestComposerFocus } from "@/lib/composer-focus";
import type { ShownDraft } from "@/lib/draft-sync";
import { formatDateTime, formatRecent } from "@/lib/format";
import { hasComposer } from "@/lib/posting";
import { lengthOf } from "@/lib/text";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { FilesElsewhere } from "./files-elsewhere";

interface DraftRowProps {
  space: Space;
  entry: ShownDraft;
  // The conversation from the person's list; missing until that is there.
  conversation: Conversation | undefined;
  now: Date;
  onCopy: () => void;
  onDelete: () => void;
}

// A draft in the overview: where it waits, how it begins and when it was last changed. It leads to its composer, also to
// shorten one that is too long to be saved; where there is none any more (an archived channel, one in which the person
// may no longer post, a thread that takes no replies), the whole text is here, to copy.
export function DraftRow({ space, entry, conversation, now, onCopy, onDelete }: DraftRowProps) {
  const texts = useMessages().drafts;
  const locale = useLocale();
  const nameOf = useConversationName(space);
  const { conversationId, threadRootId } = entry;
  const closed = conversation !== undefined && !hasComposer(conversation, threadRootId !== null);
  const tooLong = lengthOf(entry.draft.text) > LIMITS.messageLength;
  const writable = !closed && (entry.onlyHere !== "refused" || tooLong);
  const changedAt = new Date(entry.changedAt).toISOString();
  const target = {
    to: "/s/$slug/c/$conversationId",
    params: { slug: space.slug, conversationId },
    search: threadRootId === null ? {} : { thread: threadRootId },
    onClick: () => requestComposerFocus(entry.key),
  } satisfies LinkProps & { onClick: () => void };
  return (
    <li
      className="flex flex-col gap-3 px-4 py-3"
      data-testid="draft-row"
      data-conversation-id={conversationId}
      data-thread-root-id={threadRootId ?? undefined}
      data-only-here={entry.onlyHere ?? undefined}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-muted">
        {conversation === undefined ? (
          <span data-testid="draft-target">{texts.unknownConversation}</span>
        ) : (
          <Link
            {...target}
            className="flex min-w-0 items-center gap-1 text-label text-foreground underline-offset-2 hover:underline"
            data-testid="draft-target"
          >
            <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
            <span className="truncate">{nameOf(conversation)}</span>
          </Link>
        )}
        {threadRootId !== null && <span data-testid="draft-reply">{texts.reply}</span>}
        {entry.onlyHere !== null && <span data-testid="draft-only-here">{texts.onlyHere}</span>}
        <time
          className="ml-auto"
          dateTime={changedAt}
          title={formatDateTime(locale, changedAt)}
          data-testid="draft-time"
        >
          {formatRecent(locale, changedAt, now)}
        </time>
      </div>
      <p
        className={cn("min-w-0 text-body break-words whitespace-pre-wrap", writable && "line-clamp-3")}
        data-testid="draft-text"
      >
        {entry.draft.text.trim()}
      </p>
      <FilesElsewhere count={entry.filesElsewhere} />
      {closed && (
        <p className="text-caption text-muted" data-testid="draft-closed">
          {conversation.archivedAt === null ? texts.restricted : texts.archived}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Link {...target} className={buttonVariants({ variant: "ghost", size: "sm" })} data-testid="draft-open">
            <Pencil aria-hidden="true" />
            {texts.open}
          </Link>
        ) : (
          <Button variant="ghost" size="sm" onClick={onCopy} data-testid="draft-copy">
            <Copy aria-hidden="true" />
            {texts.copy}
          </Button>
        )}
        <Button variant="dangerGhost" size="sm" onClick={onDelete} data-testid="draft-delete">
          <Trash2 aria-hidden="true" />
          {texts.delete}
        </Button>
      </div>
    </li>
  );
}
