import { RetentionLine } from "@/components/retention/retention-line";
import { creationLine, isChannel, isOwnChat } from "@/lib/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { CreatorLookup } from "./use-creator";

interface HistoryStartProps {
  space: Space;
  conversation: Conversation;
  creator: CreatorLookup;
}

// The start of a conversation: the heading, for how long its messages are kept and, for a channel, when and by whom it
// was created; for the person's own chat, what it is for. Where retention deleted what came first (3.35), the heading
// does not call this the start.
export function HistoryStart({ space, conversation, creator }: HistoryStartProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.history;
  const own = isOwnChat(conversation) ? messages.conversation.own : null;
  const line =
    creator.state === "known" ? creationLine(conversation, creator.member, texts.created, locale, new Date()) : null;
  return (
    <div className="flex flex-col gap-1 px-4 pt-4 pb-2 md:px-6">
      {/* data-creator: whether the line below is settled, for the browser tests. */}
      <h2 className="text-heading" data-testid="history-start" data-creator={creator.state}>
        {(conversation.expiredSeq ?? 0) > 0 ? texts.expired : (own?.title ?? texts.start)}
      </h2>
      {own !== null && (
        <p className="text-muted" data-testid="history-own">
          {own.text}
        </p>
      )}
      <RetentionLine space={space} conversation={conversation} testId="history-retention" />
      {line !== null ? (
        <p className="text-caption text-muted wrap-anywhere" data-testid="history-created">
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
