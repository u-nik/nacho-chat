import { Trash2 } from "lucide-react";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { CustomEmoji } from "@/types";

interface CustomEmojiRowProps {
  emoji: CustomEmoji;
  // Whether the person may remove it: whoever added it, and whoever manages the emoji.
  removable: boolean;
  busy: boolean;
  onRemove: () => void;
}

// An emoji of the Space in the list: its picture and its name as a message shows it.
export function CustomEmojiRow({ emoji, removable, busy, onRemove }: CustomEmojiRowProps) {
  const texts = useMessages().customEmoji;
  return (
    <li
      className="flex min-h-14 items-center gap-3 px-4 py-2"
      data-testid="emoji-row"
      data-emoji-id={emoji.id}
      data-name={emoji.name}
    >
      <span className="flex size-10 shrink-0 items-center justify-center">
        <CustomEmojiImage emoji={emoji} size="large" decorative />
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-code" data-testid="emoji-name">
        :{emoji.name}:
      </span>
      {removable && (
        <Button
          variant="dangerGhost"
          size="icon"
          aria-label={texts.remove.open({ name: emoji.name })}
          title={texts.remove.open({ name: emoji.name })}
          disabled={busy}
          onClick={onRemove}
          data-testid="emoji-remove"
        >
          <Trash2 aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}
