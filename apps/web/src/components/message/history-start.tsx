import { creationLine, isChannel } from "@/lib/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation } from "@/types";
import type { CreatorLookup } from "./use-creator";

interface HistoryStartProps {
  conversation: Conversation;
  creator: CreatorLookup;
}

// The start of a conversation: the heading and, for a channel, when and by whom it was created.
export function HistoryStart({ conversation, creator }: HistoryStartProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.history;
  const words = { ...texts.created, bot: messages.members.bot };
  const line = creator.state === "known" ? creationLine(conversation, creator.member, words, locale, new Date()) : null;
  return (
    <div className="flex flex-col gap-1 px-4 pt-4 pb-2 md:px-6">
      {/* data-creator: whether the line below is settled, for the browser tests. */}
      <h2 className="text-heading" data-testid="history-start" data-creator={creator.state}>
        {texts.start}
      </h2>
      {line !== null ? (
        <p className="text-caption text-muted" data-testid="history-created">
          {line}
        </p>
      ) : (
        // A channel whose creator is not known (yet) keeps a line's room, so that the history below moves less.
        isChannel(conversation) && (
          <p aria-hidden="true" className="text-caption">
            {"\u00a0"}
          </p>
        )
      )}
    </div>
  );
}
