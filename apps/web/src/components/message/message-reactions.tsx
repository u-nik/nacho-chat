import { Check, SmilePlus } from "lucide-react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const CHIP =
  "flex h-8 items-center gap-1 rounded-full pointer-coarse:h-touch border border-border bg-surface px-2 text-label transition duration-(--dur-1) hover:bg-surface-raised motion-safe:active:scale-96 disabled:pointer-events-none aria-pressed:border-control aria-pressed:bg-surface-raised";

interface MessageReactionsProps {
  message: Message;
  // In an archived channel the reactions stay as they are.
  canReact: boolean;
  onToggle: (emoji: string) => void;
}

// The reactions below a message: one button per emoji with the count. It is pressed and carries a check mark if the
// person has reacted that way; a click sets the person's own reaction or takes it back.
export function MessageReactions({ message, canReact, onToggle }: MessageReactionsProps) {
  const texts = useMessages().reactions;
  if (message.reactions.length === 0) {
    return null;
  }
  return (
    <ul aria-label={texts.label} className="flex flex-wrap gap-1 py-1" data-testid="reactions">
      {message.reactions.map((reaction) => {
        const reacted = reaction.reacted === true;
        return (
          <li key={reaction.emoji}>
            <button
              type="button"
              aria-pressed={reacted}
              aria-label={texts.toggle(reaction.emoji, reaction.count)}
              disabled={!canReact}
              className={CHIP}
              onClick={() => onToggle(reaction.emoji)}
              data-testid="reaction"
              data-emoji={reaction.emoji}
              data-count={reaction.count}
              data-reacted={reacted}
            >
              <span aria-hidden="true">{reaction.emoji}</span>
              <span aria-hidden="true" className="text-caption font-semibold">
                {reaction.count}
              </span>
              {reacted && <Check aria-hidden="true" className="size-4" data-testid="reaction-own" />}
            </button>
          </li>
        );
      })}
      {canReact && (
        <li>
          <EmojiPicker label={texts.add} onPick={onToggle} className="rounded-full" testId="reaction-add">
            <SmilePlus aria-hidden="true" />
          </EmojiPicker>
        </li>
      )}
    </ul>
  );
}
