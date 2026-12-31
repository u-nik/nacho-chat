import { LoaderCircle, RotateCcw, Timer, TriangleAlert } from "lucide-react";
import { OutgoingAttachments } from "@/components/files/outgoing-attachments";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { isChannel } from "@/lib/conversations";
import type { OutgoingRow } from "@/lib/messages";
import type { OutgoingMessage as OutgoingEntry } from "@/lib/outbox";
import { isMarked } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { type Messages, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { AcknowledgementRequest } from "./acknowledgement-request";
import { AlsoSentMark } from "./also-sent-mark";
import { MessageBody } from "./message-body";
import { PriorityMark } from "./priority-mark";

interface OutgoingMessageProps {
  row: OutgoingRow;
  space: Space;
  conversation: Conversation;
  // Name and picture under which the person appears in the Space.
  author: { name: string; avatarUrl: string | null };
  // The history shows who has seen the person's own messages: the text keeps clear of that mark, which comes once the
  // server has the message (MessageRow).
  marked: boolean;
  onRetry: (entry: OutgoingEntry) => void;
  onDiscard: (entry: OutgoingEntry) => void;
}

// Why a self-deleting message was refused, where the Space or the conversation has changed since the person chose it; the
// error itself speaks of other things.
function selfDeletingRefusal(
  code: string,
  space: Space,
  conversation: Conversation,
  texts: Messages["selfDeleting"]["refused"],
): string | null {
  if (code === "channel_shared") {
    return texts.shared;
  }
  return code === "forbidden" && space.settings.selfDeletingMessages !== true && conversation.shared == null
    ? texts.notAllowed
    : null;
}

// A message that the server has not confirmed yet: "sending …" stands where its time will be. If sending fails, it
// stays: with the reason below it, a retry and the option to discard it.
export function OutgoingMessage({
  row,
  space,
  conversation,
  author,
  marked,
  onRetry,
  onDiscard,
}: OutgoingMessageProps) {
  const messages = useMessages();
  const texts = messages.message;
  const { entry, grouped } = row;
  const failure = entry.status === "failed" ? describeError(entry.error, messages.errors) : null;
  const selfDeleting = entry.selfDeleting !== null;
  const refusal =
    selfDeleting && failure !== null
      ? selfDeletingRefusal(failure.code, space, conversation, messages.selfDeleting.refused)
      : null;
  const member = { id: space.membership.memberId, name: author.name, avatarUrl: author.avatarUrl };
  return (
    <div
      className={cn("flex gap-3 px-4 py-1 data-[grouped=false]:pt-3 md:px-6", marked && "max-md:pr-6")}
      data-testid="outgoing-message"
      data-client-id={entry.clientId}
      data-status={entry.status}
      data-grouped={grouped}
    >
      {grouped ? <span className="w-10 shrink-0" /> : <MemberPicture member={member} className="self-start" />}
      <div className="flex min-w-0 max-w-3xl flex-1 flex-col gap-1">
        {entry.alsoInConversation && <AlsoSentMark channel={isChannel(conversation)} pending />}
        {(!grouped || failure === null) && (
          <p className="flex min-w-0 items-baseline gap-2">
            {!grouped && (
              <MemberName member={member} touch="row" className="text-label font-semibold" testId="outgoing-author" />
            )}
            {failure === null && (
              <span role="status" className="flex shrink-0 items-center gap-1 text-caption text-muted">
                <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
                {texts.sending}
              </span>
            )}
          </p>
        )}
        {isMarked(entry.marks) && (
          <p className="flex min-w-0 flex-wrap items-center gap-2">
            <PriorityMark priority={entry.marks.priority} />
            {entry.marks.acknowledgementRequested && <AcknowledgementRequest />}
          </p>
        )}
        {selfDeleting && (
          <p className="flex items-center gap-2 text-caption text-muted" data-testid="outgoing-self-deleting">
            <Timer aria-hidden="true" className="size-4 shrink-0" />
            {messages.selfDeleting.message}
          </p>
        )}
        <div className={failure === null ? "opacity-50" : undefined}>
          {entry.body !== "" && (
            <MessageBody
              body={entry.body}
              space={space}
              mentions={entry.mentions}
              mentionsAll={entry.mentionsAll}
              groupMentions={entry.groupMentions}
              customEmoji={entry.customEmoji}
              passing={selfDeleting}
            />
          )}
          <OutgoingAttachments attachments={entry.attachments} />
        </div>
        {failure !== null && (
          <div role="alert" className="flex flex-wrap items-center gap-2" data-code={failure.code}>
            {/* In a narrow window the reason takes the line for itself; the buttons then sit together below it. */}
            <p className="flex min-w-48 flex-1 flex-wrap items-center gap-x-1 text-caption">
              <span className="flex items-center gap-1 text-danger">
                <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
                {texts.notSent}
              </span>
              <span className="text-muted">{refusal ?? failure.title}</span>
            </p>
            {failure.requestId !== "" && (
              <p className="text-caption text-muted">
                {messages.errorView.reference({ requestId: failure.requestId })}
              </p>
            )}
            <Button variant="outline" size="sm" onClick={() => onRetry(entry)} data-testid="outgoing-retry">
              <RotateCcw aria-hidden="true" />
              {texts.retry}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDiscard(entry)} data-testid="outgoing-discard">
              {texts.discard}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
