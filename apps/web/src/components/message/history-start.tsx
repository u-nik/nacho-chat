import { useQuery } from "@tanstack/react-query";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { creationLine, isChannel } from "@/lib/conversations";
import { memberQueries } from "@/lib/queries/members";
import { useLocale, useMessages } from "@/messages";
import type { Conversation } from "@/types";

interface HistoryStartProps {
  spaceId: string;
  conversation: Conversation;
}

// The start of a conversation: the heading and, for a channel, when and by whom it was created. The creator's name is
// the one they have in the Space now. A creator the reader may not see (a guest's case) is not found, and the line then
// names only the day.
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
  // The line waits for the creator, so that it does not change under the reader's eyes.
  const known = createdBy === null || creator.status !== "pending";
  const line = known ? creationLine(conversation, creator.data ?? null, texts.created, locale, new Date()) : null;
  return (
    <div className="flex flex-col gap-1 px-4 pt-4 pb-2 md:px-6">
      <h2 className="text-heading" data-testid="history-start">
        {texts.start}
      </h2>
      {line !== null && (
        <p className="text-caption text-muted" data-testid="history-created">
          {line}
        </p>
      )}
    </div>
  );
}
