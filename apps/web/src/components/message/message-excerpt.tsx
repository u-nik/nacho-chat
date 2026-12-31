import { Link } from "@tanstack/react-router";
import { MessagesSquare, Paperclip } from "lucide-react";
import type { ReactNode } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { formatDateTime, formatRecent } from "@/lib/format";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { ForwardedBlock } from "./forwarded-block";
import { MessageBody } from "./message-body";
import { MessageLabel } from "./message-label";
import { PriorityMark } from "./priority-mark";
import { ViaMark } from "./via-mark";

interface MessageExcerptProps {
  space: Space;
  message: Message;
  // The words that matched, where a search found the message.
  matches?: readonly string[];
  // The message's conversation, as far as the person's list knows it, and its name.
  conversation: Conversation | undefined;
  conversationName: string | null;
  now: Date;
  // Of the excerpt; its parts are named after it.
  testId: string;
  // What belongs to the message in the view that shows it, below it.
  children?: ReactNode;
}

// A message outside its conversation, as the search and the "Saved" view show it: where and by whom, below it what it
// says. The header leads to the message in its conversation.
export function MessageExcerpt({
  space,
  message,
  matches,
  conversation,
  conversationName,
  now,
  testId,
  children,
}: MessageExcerptProps) {
  const messages = useMessages();
  const texts = messages.search;
  const locale = useLocale();
  return (
    <article
      className="flex flex-col gap-2 px-4 py-3"
      data-testid={testId}
      data-message-id={message.id}
      data-conversation-id={message.conversationId}
    >
      <Link
        to="/s/$slug/c/$conversationId/m/$messageId"
        params={{ slug: space.slug, conversationId: message.conversationId, messageId: message.id }}
        className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-muted hover:text-foreground pointer-coarse:min-h-touch"
        data-testid={`${testId}-link`}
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
        <ImportedMark kind={message.author.kind} />
        <MessageLabel label={message.label} />
        <ViaMark via={message.via} />
        <PriorityMark priority={message.priority} />
        <time dateTime={message.createdAt} title={formatDateTime(locale, message.createdAt)}>
          {formatRecent(locale, message.createdAt, now)}
        </time>
        {message.threadRootId !== null && (
          <span className="flex items-center gap-1" data-testid={`${testId}-reply`}>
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
          {...(matches === undefined ? {} : { matches })}
          inSentence={message.kind === "action"}
          // A long text shows its beginning; it appears in full in the conversation.
          className="max-h-48 overflow-hidden"
        />
      )}
      {message.forwarded != null && (
        <ForwardedBlock
          forwarded={message.forwarded}
          space={space}
          brief
          {...(matches === undefined ? {} : { matches })}
        />
      )}
      {message.attachments.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid={`${testId}-files`}>
          {message.attachments.map((file) => (
            <li key={file.id} className="flex min-w-0 items-center gap-2 text-caption text-muted">
              <Paperclip aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate" data-testid={`${testId}-file`}>
                {file.name}
              </span>
            </li>
          ))}
        </ul>
      )}
      {children}
    </article>
  );
}
