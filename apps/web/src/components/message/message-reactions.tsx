import { Check, SmilePlus } from "lucide-react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { customEmojiToken, reactionLabel } from "@/lib/custom-emoji";
import { useMessages } from "@/messages";
import type { Message } from "@/types";
import { ReactionEmoji } from "./reaction-emoji";

const CHIP =
  "flex h-8 items-center gap-1 rounded-full pointer-coarse:h-touch border border-border bg-surface px-2 text-caption font-semibold transition duration-(--dur-1) hover:bg-surface-raised motion-safe:active:scale-96 disabled:pointer-events-none aria-pressed:border-control aria-pressed:bg-surface-raised";

interface MessageReactionsProps {
  message: Message;
  // The Space of the message: its emoji are reactions too (3.28).
  spaceId: string;
  // In an archived channel the reactions stay as they are.
  canReact: boolean;
  onToggle: (emoji: string) => void;
}

// The reactions below a message: one button per emoji with the count. It is pressed and starts with a check mark if
// the person has reacted that way; a click sets the person's own reaction or takes it back. An emoji of the Space shows
// its picture, or its token as text where the message names no emoji behind it.
export function MessageReactions({ message, spaceId, canReact, onToggle }: MessageReactionsProps) {
  const texts = useMessages().reactions;
  if (message.reactions.length === 0) {
    return null;
  }
  return (
    <ul aria-label={texts.label} className="flex flex-wrap gap-1 py-1" data-own-taps data-testid="reactions">
      {message.reactions.map((reaction) => {
        const reacted = reaction.reacted === true;
        return (
          <li key={reaction.emoji}>
            <button
              type="button"
              aria-pressed={reacted}
              aria-label={texts.toggle({
                emoji: reactionLabel(reaction.emoji, message.customEmoji),
                count: reaction.count,
              })}
              disabled={!canReact}
              className={CHIP}
              onClick={() => onToggle(reaction.emoji)}
              data-testid="reaction"
              data-emoji={reaction.emoji}
              data-count={reaction.count}
              data-reacted={reacted}
            >
              {reacted && <Check aria-hidden="true" className="size-4" data-testid="reaction-own" />}
              <span aria-hidden="true" className="flex items-center">
                <ReactionEmoji emoji={reaction.emoji} customEmoji={message.customEmoji} />
              </span>
              <span aria-hidden="true">{reaction.count}</span>
            </button>
          </li>
        );
      })}
      {canReact && (
        <li>
          <EmojiPicker
            label={texts.add}
            onPick={onToggle}
            spaceEmoji={{ spaceId, onPick: (emoji) => onToggle(customEmojiToken(emoji.id)) }}
            className="rounded-full"
            testId="reaction-add"
          >
            <SmilePlus aria-hidden="true" />
          </EmojiPicker>
        </li>
      )}
    </ul>
  );
}
