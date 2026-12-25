import { Link } from "@tanstack/react-router";
import { MessagesSquare, Paperclip } from "lucide-react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ForwardedBlock } from "@/components/message/forwarded-block";
import { MessageBody } from "@/components/message/message-body";
import { MessageLabel } from "@/components/message/message-label";
import { ViaMark } from "@/components/message/via-mark";
import { formatDateTime, formatRecent } from "@/lib/format";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, SearchResult, Space } from "@/types";

interface SearchHitProps {
  space: Space;
  hit: SearchResult;
  // The match's conversation, as far as the person's list knows it, and its name.
  conversation: Conversation | undefined;
  conversationName: string | null;
  now: Date;
}

// A search match: where and by whom, below it the message with the words that matched. The header leads to the message
// in its conversation.
export function SearchHit({ space, hit, conversation, conversationName, now }: SearchHitProps) {
  const messages = useMessages();
  const texts = messages.search;
  const locale = useLocale();
  const { message, matches } = hit;
  return (
    <li>
      <article
        className="flex flex-col gap-2 px-4 py-3"
        data-testid="search-hit"
        data-message-id={message.id}
        data-conversation-id={message.conversationId}
      >
        <Link
          to="/s/$slug/c/$conversationId/m/$messageId"
          params={{ slug: space.slug, conversationId: message.conversationId, messageId: message.id }}
          className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-muted hover:text-foreground pointer-coarse:min-h-touch"
          data-testid="search-hit-link"
        >
          {conversation !== undefined && conversationName !== null && (
            <span className="flex min-w-0 items-center gap-1">
              <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
              <span className="truncate">{conversationName}</span>
            </span>
          )}
          <span className="text-label text-foreground">
            {memberLabel(message.author, messages.members.deletedAccount)}
          </span>
          <BotBadge kind={message.author.kind} />
          <GuestMark guest={message.author.guest} />
          <ExternalMark space={externalSpaceOf(message.author)} />
          <MessageLabel label={message.label} />
          <ViaMark via={message.via} />
          <time dateTime={message.createdAt} title={formatDateTime(locale, message.createdAt)}>
            {formatRecent(locale, message.createdAt, now)}
          </time>
          {message.threadRootId !== null && (
            <span className="flex items-center gap-1" data-testid="search-hit-reply">
              <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
              {texts.inThread}
            </span>
          )}
          <span className="sr-only">{texts.open}</span>
        </Link>
        {message.body !== "" && (
          <MessageBody
            body={message.body}
            space={space}
            mentions={message.mentions}
            mentionsAll={message.mentionsAll}
            groupMentions={message.groupMentions}
            customEmoji={message.customEmoji}
            matches={matches}
            inSentence={message.kind === "action"}
            // A long text shows its beginning; it appears in full in the conversation.
            className="max-h-48 overflow-hidden"
          />
        )}
        {message.forwarded != null && (
          <ForwardedBlock forwarded={message.forwarded} space={space} brief matches={matches} />
        )}
        {message.attachments.length > 0 && (
          <ul className="flex flex-col gap-1" data-testid="search-hit-files">
            {message.attachments.map((file) => (
              <li key={file.id} className="flex min-w-0 items-center gap-2 text-caption text-muted">
                <Paperclip aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate" data-testid="search-hit-file">
                  {file.name}
                </span>
              </li>
            ))}
          </ul>
        )}
      </article>
    </li>
  );
}
