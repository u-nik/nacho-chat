import { useQuery } from "@tanstack/react-query";
import { EmojiText } from "@/components/emoji/emoji-text";
import { THREAD_SUMMARY_LENGTH } from "@/constants/chat";
import { withoutText } from "@/lib/forwarding";
import { knownCodeReader } from "@/lib/markdown-syntax";
import { decodeMentions } from "@/lib/mentions";
import { unstructured } from "@/lib/plain-text";
import { conversationQueries } from "@/lib/queries/conversations";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { RepliedMessage, Space } from "@/types";
import { useNamedMessage } from "./use-named-message";

interface RepliedMarkProps {
  space: Space;
  // The message whose thread the reply is in.
  root: RepliedMessage;
  onOpen: () => void;
}

// The mark on a reply in the history of its conversation: what it answers, as the way into the thread.
export function RepliedMark({ space, root, onOpen }: RepliedMarkProps) {
  const messages = useMessages();
  const formulas = hasFormulas(space);
  const named = useNamedMessage(space.id, root);
  // Read only: the sidebar holds the person's conversations; here they name the channels a text refers to.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const channelName = (id: string) => conversations?.items.find((entry) => entry.id === id)?.name ?? null;
  // A message without text carries files, unless it is the entry of a call.
  const text =
    root.deletedAt !== null
      ? messages.message.deleted
      : root.kind === "call"
        ? messages.call.entry
        : root.body === ""
          ? withoutText({ attachments: { length: root.attachmentCount } }, messages)
          : decodeMentions(
              unstructured(root.body, formulas),
              named.mentions,
              channelName,
              knownCodeReader(formulas),
              named.groupMentions,
            ).text;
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
        <EmojiText text={text} customEmoji={root.customEmoji} limit={THREAD_SUMMARY_LENGTH} formulas={formulas} />
      </span>
    </button>
  );
}
