import { useQuery } from "@tanstack/react-query";
import { EmojiText } from "@/components/emoji/emoji-text";
import { THREAD_SUMMARY_LENGTH } from "@/constants/chat";
import { beganWithScreen } from "@/lib/calls";
import { withoutText } from "@/lib/forwarding";
import { knownCodeRanges } from "@/lib/markdown-syntax";
import { decodeMentions } from "@/lib/mentions";
import { conversationQueries } from "@/lib/queries/conversations";
import { useMessages } from "@/messages";
import type { RepliedMessage } from "@/types";
import { useNamedMessage } from "./use-named-message";

interface RepliedMarkProps {
  spaceId: string;
  // The message whose thread the reply is in.
  root: RepliedMessage;
  onOpen: () => void;
}

// The mark on a reply in the history of its conversation: what it answers, as the way into the thread.
export function RepliedMark({ spaceId, root, onOpen }: RepliedMarkProps) {
  const messages = useMessages();
  const named = useNamedMessage(spaceId, root);
  // Read only: the sidebar holds the person's conversations; here they name the channels a text refers to.
  const { data: conversations } = useQuery({ ...conversationQueries.list(spaceId), enabled: false });
  const channelName = (id: string) => conversations?.items.find((entry) => entry.id === id)?.name ?? null;
  // A message without text carries files, unless it is the entry of a call.
  const text =
    root.deletedAt !== null
      ? messages.message.deleted
      : root.kind === "call"
        ? beganWithScreen({ startedWith: root.callStartedWith })
          ? messages.call.shared.running
          : messages.call.entry
        : root.body === ""
          ? withoutText({ attachments: { length: root.attachmentCount } }, messages)
          : decodeMentions(root.body, named.mentions, channelName, knownCodeRanges, named.groupMentions).text;
  return (
    <button
      type="button"
      className="mb-1 flex w-fit max-w-full flex-wrap items-center gap-x-1 rounded-control text-left text-caption text-muted hover:text-foreground pointer-coarse:min-h-touch"
      onClick={onOpen}
      data-testid="message-replied"
      data-root-id={root.id}
    >
      <span>{messages.thread.also.replied}</span>
      <span
        className="line-clamp-1 min-w-0 wrap-anywhere font-semibold underline underline-offset-2"
        data-testid="message-replied-text"
      >
        <EmojiText text={text} customEmoji={root.customEmoji} limit={THREAD_SUMMARY_LENGTH} />
      </span>
    </button>
  );
}
