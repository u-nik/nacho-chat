import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleAlert, Clock, Paperclip, Pencil, SendHorizontal, Trash2, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { AcknowledgementRequest } from "@/components/message/acknowledgement-request";
import { MessageBody } from "@/components/message/message-body";
import { PriorityMark } from "@/components/message/priority-mark";
import { ViaMark } from "@/components/message/via-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isChannel } from "@/lib/conversations";
import { usedCustomEmoji } from "@/lib/custom-emoji";
import { formatDateTime, formatDue } from "@/lib/format";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { failureOf, isFailed } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, ScheduledMessage, Space } from "@/types";

interface ScheduledRowProps {
  space: Space;
  message: ScheduledMessage;
  // The conversation from the person's list; missing if they no longer see it.
  conversation: Conversation | undefined;
  now: Date;
  // An action is running or the list is reloading after one.
  busy: boolean;
  onEdit: () => void;
  onReschedule: () => void;
  onSendNow: () => void;
  onDelete: () => void;
}

// A scheduled message in the view: where and when it goes out, its text as it will appear, its files and, if sending
// failed, why. Its actions change only this message.
export function ScheduledRow({
  space,
  message,
  conversation,
  now,
  busy,
  onEdit,
  onReschedule,
  onSendNow,
  onDelete,
}: ScheduledRowProps) {
  const messages = useMessages();
  const texts = messages.scheduled;
  // A scheduled message names no emoji: the Space's list shows those it uses.
  const spaceEmoji = useQuery(customEmojiQueries.list(space.id)).data?.items;
  const customEmoji = useMemo(() => usedCustomEmoji(message.body, spaceEmoji ?? []), [message.body, spaceEmoji]);
  const locale = useLocale();
  const nameOf = useConversationName(space);
  const failed = isFailed(message);
  const failure = failureOf(message);
  const when = formatDue(locale, message.sendAt, now);
  return (
    <li
      className="flex flex-col gap-3 px-4 py-3"
      data-testid="scheduled-row"
      data-id={message.id}
      data-state={message.state}
      data-conversation-id={message.conversationId}
      data-thread-root-id={message.threadRootId ?? undefined}
      data-send-at={message.sendAt}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-muted">
        {conversation === undefined ? (
          <span data-testid="scheduled-target">{texts.unknownConversation}</span>
        ) : (
          <Link
            to="/s/$slug/c/$conversationId"
            params={{ slug: space.slug, conversationId: message.conversationId }}
            search={message.threadRootId === null ? {} : { thread: message.threadRootId }}
            className="flex min-w-0 items-center gap-1 text-label text-foreground underline-offset-2 hover:underline"
            data-testid="scheduled-target"
          >
            <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
            <span className="truncate">{nameOf(conversation)}</span>
          </Link>
        )}
        {message.threadRootId !== null && (
          <span data-testid="scheduled-reply" data-also={message.alsoInConversation === true}>
            {message.alsoInConversation !== true
              ? texts.reply
              : conversation === undefined || isChannel(conversation)
                ? texts.replyAndChannel
                : texts.replyAndDirect}
          </span>
        )}
        <ViaMark via={message.via} />
        <PriorityMark priority={message.priority} />
        {message.acknowledgementRequested === true && <AcknowledgementRequest />}
        {failed && (
          <Badge variant="danger" className="ml-auto" data-testid="scheduled-not-sent">
            <TriangleAlert aria-hidden="true" className="text-danger" />
            {texts.notSent}
          </Badge>
        )}
      </div>
      <p className="text-caption text-muted">
        <time dateTime={message.sendAt} title={formatDateTime(locale, message.sendAt)} data-testid="scheduled-time">
          {failed ? texts.dueAt({ when }) : texts.scheduledFor({ when })}
        </time>
      </p>
      {message.body !== "" && (
        <MessageBody
          body={message.body}
          space={space}
          mentions={message.mentions}
          mentionsAll={message.mentionsAll}
          customEmoji={customEmoji}
        />
      )}
      {message.attachments.length > 0 && (
        <ul aria-label={texts.files} className="flex flex-wrap gap-x-4 gap-y-1" data-testid="scheduled-files">
          {message.attachments.map((file) => (
            <li key={file.id} className="flex min-w-0 items-center gap-1 text-caption text-muted">
              <Paperclip aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate" data-testid="scheduled-file">
                {file.name}
              </span>
            </li>
          ))}
        </ul>
      )}
      {failed && (
        <div
          className="flex items-start gap-3 rounded-control border border-danger bg-danger/10 p-3"
          data-testid="scheduled-failure"
          data-failure={failure}
        >
          <span className="flex h-5 items-center">
            <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-label">{texts.failures[failure]}</p>
            <p className="text-caption text-muted">{texts.newTime}</p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={onEdit} data-testid="scheduled-edit">
          <Pencil aria-hidden="true" />
          {texts.edit}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onReschedule} data-testid="scheduled-reschedule">
          <Clock aria-hidden="true" />
          {texts.reschedule}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onSendNow} data-testid="scheduled-send-now">
          <SendHorizontal aria-hidden="true" />
          {texts.sendNow}
        </Button>
        <Button variant="dangerGhost" size="sm" disabled={busy} onClick={onDelete} data-testid="scheduled-delete">
          <Trash2 aria-hidden="true" />
          {texts.delete}
        </Button>
      </div>
    </li>
  );
}
