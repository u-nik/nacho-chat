import { Link } from "@tanstack/react-router";
import { Fragment, type KeyboardEvent } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { EmojiText } from "@/components/emoji/emoji-text";
import { MessageLabel } from "@/components/message/message-label";
import { PriorityMark } from "@/components/message/priority-mark";
import { ReactionEmoji } from "@/components/message/reaction-emoji";
import { ViaMark } from "@/components/message/via-mark";
import { Badge } from "@/components/ui/badge";
import { THREAD_SUMMARY_LENGTH } from "@/constants/chat";
import { formatDateTime, formatRecent } from "@/lib/format";
import { said, withoutText } from "@/lib/forwarding";
import { knownCodeReader } from "@/lib/markdown-syntax";
import { decodeMentions } from "@/lib/mentions";
import { unstructured } from "@/lib/plain-text";
import { shownPriority } from "@/lib/priority";
import { hasFormulas } from "@/lib/spaces";
import { textAround } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import type { ActivityEntry, Conversation, Space } from "@/types";
import { ActivityActors } from "./activity-actors";

interface ActivityRowProps {
  space: Space;
  entry: ActivityEntry;
  // A reaction since the person's last visit.
  isNew: boolean;
  // The message's conversation, as far as the person's list knows it, and its name.
  conversation: Conversation | undefined;
  conversationName: string | null;
  channelName: (id: string) => string | null;
  now: Date;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

// One entry of the activity: who did what, where and when, and the message. It leads there; a reply opens its thread.
export function ActivityRow({
  space,
  entry,
  isNew,
  conversation,
  conversationName,
  channelName,
  now,
  onKeyDown,
}: ActivityRowProps) {
  const messages = useMessages();
  const texts = messages.activity;
  const locale = useLocale();
  const { message, reactions } = entry;
  const actor = reactions?.members[0] ?? message.author;
  const [reacted, reactedAfter] = textAround((emoji) => texts.reacted({ count: reactions?.memberCount ?? 0, emoji }));
  const formulas = hasFormulas(space);
  const text = textOf(entry, messages, channelName, formulas);
  // Told as a reply, it is read in its thread, also if it was sent to the conversation as well: there it would stay
  // unread. The page of any other message leads to where that is itself.
  const rootId = entry.kind === "thread" ? message.threadRootId : null;
  return (
    <li>
      <Link
        to="/s/$slug/c/$conversationId/m/$messageId"
        params={{ slug: space.slug, conversationId: message.conversationId, messageId: rootId ?? message.id }}
        search={rootId === null ? {} : { thread: rootId, reply: message.id }}
        className="flex gap-3 px-4 py-3 hover:bg-surface-raised"
        onKeyDown={onKeyDown}
        data-testid="activity-entry"
        data-kind={entry.kind}
        data-message-id={message.id}
        data-unread={entry.unread}
        data-new={isNew}
      >
        <Avatar id={actor.id} name={actor.name} src={actor.avatarUrl} size="sm" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-start gap-2">
            <span className="min-w-0 flex-1 wrap-anywhere" data-testid="activity-what">
              {reactions === null ? (
                <>
                  <ActivityActors members={[message.author]} others={0} />{" "}
                  {(message.label != null || message.via != null) && (
                    <>
                      <span className="inline-flex max-w-full items-baseline gap-1 align-bottom">
                        <MessageLabel label={message.label} />
                        <ViaMark via={message.via} />
                      </span>{" "}
                    </>
                  )}
                  {what(entry, texts, messages.call.started)}
                </>
              ) : (
                <>
                  <ActivityActors {...shownReactors(reactions)} /> {reacted}
                  {reactions.emoji.map((emoji, index) => (
                    <Fragment key={emoji}>
                      {index > 0 && " "}
                      <ReactionEmoji emoji={emoji} customEmoji={message.customEmoji} named />
                    </Fragment>
                  ))}
                  {reactedAfter}
                </>
              )}
            </span>
            {(entry.unread || isNew) && (
              <Badge variant="new" data-testid="activity-mark">
                {entry.unread ? texts.unread : texts.new}
              </Badge>
            )}
          </span>
          {text !== null && (
            <span className="text-muted wrap-anywhere" data-testid="activity-text">
              {shownPriority(message.priority) !== null && (
                <>
                  <PriorityMark priority={message.priority} />{" "}
                </>
              )}
              <EmojiText
                text={text}
                customEmoji={said(message).customEmoji}
                limit={THREAD_SUMMARY_LENGTH}
                formulas={formulas}
              />
            </span>
          )}
          <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
            {conversation !== undefined && conversationName !== null && (
              <span className="flex min-w-0 items-center gap-1">
                <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
                <span className="truncate" data-testid="activity-place">
                  {conversationName}
                </span>
              </span>
            )}
            <time dateTime={entry.at} title={formatDateTime(locale, entry.at)} className="shrink-0">
              {formatRecent(locale, entry.at, now)}
            </time>
          </span>
        </span>
      </Link>
    </li>
  );
}

// What the message says, or what it forwards if it has no comment. Without text it carries files, or it is the entry of a
// call, which "started a call" says already.
function textOf(
  { message, reactions }: ActivityEntry,
  messages: ReturnType<typeof useMessages>,
  channelName: ActivityRowProps["channelName"],
  formulas: boolean,
): string | null {
  const shown = said(message);
  if (shown.body !== "") {
    return decodeMentions(
      unstructured(shown.body, formulas),
      shown.mentions,
      channelName,
      knownCodeReader(formulas),
      shown.groupMentions,
    ).text;
  }
  if (message.kind === "call") {
    return reactions === null ? null : messages.call.entry;
  }
  return withoutText(shown, messages);
}

// The server names three of those who reacted; if there are more, two and how many others.
function shownReactors({ members, memberCount }: NonNullable<ActivityEntry["reactions"]>) {
  const all = memberCount <= members.length;
  const named = all ? members : members.slice(0, 2);
  return { members: named, others: memberCount - named.length };
}

// What the author of the message did.
function what(
  { kind, message }: ActivityEntry,
  texts: ReturnType<typeof useMessages>["activity"],
  startedCall: string,
): string {
  if (message.kind === "call") {
    return startedCall;
  }
  switch (kind) {
    case "mention":
      return message.threadRootId === null ? texts.mentioned : texts.mentionedInThread;
    case "keyword":
      return message.threadRootId === null ? texts.saidKeyword : texts.saidKeywordInThread;
    case "thread":
      return texts.replied;
    case "direct":
      return texts.wroteToYou;
    default:
      return texts.wrote;
  }
}
