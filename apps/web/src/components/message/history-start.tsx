import { useQuery } from "@tanstack/react-query";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { hasErrorCode } from "@/lib/api/errors";
import { creationLine, isChannel } from "@/lib/conversations";
import { memberQueries } from "@/lib/queries/members";
import { useLocale, useMessages } from "@/messages";
import type { Conversation } from "@/types";

interface HistoryStartProps {
  spaceId: string;
  conversation: Conversation;
}

// The start of a conversation: the heading and, for a channel, when and by whom it was created.
export function HistoryStart({ spaceId, conversation }: HistoryStartProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.history;
  const createdBy = isChannel(conversation) ? conversation.createdBy : null;
  const creator = useQuery({
    ...memberQueries.one(spaceId, createdBy ?? ""),
    enabled: createdBy !== null,
    staleTime: MEMBER_REFERENCE_STALE_MS,
    // Whoever was asked for once in vain is not asked for again each time the start scrolls back into view.
    retryOnMount: false,
  });
  const words = { ...texts.created, bot: messages.members.bot };
  // Not found is a creator the reader does not see; any other failure leaves the line out rather than pass for that.
  const unseen = createdBy === null || hasErrorCode(creator.error, "not_found");
  const shown = unseen ? null : creator.data;
  const line = shown === undefined ? null : creationLine(conversation, shown, words, locale, new Date());
  return (
    <div className="flex flex-col gap-1 px-4 pt-4 pb-2 md:px-6">
      <h2 className="text-heading" data-testid="history-start">
        {texts.start}
      </h2>
      {line !== null ? (
        <p className="text-caption text-muted" data-testid="history-created">
          {line}
        </p>
      ) : (
        // A channel keeps the line's room while its creator loads: the history below does not move when it arrives.
        isChannel(conversation) && (
          <p aria-hidden="true" className="text-caption">
            {"\u00a0"}
          </p>
        )
      )}
    </div>
  );
}
