import { useMemo, useState } from "react";
import type { EmojiEntry } from "@/lib/emoji";
import { useHold } from "@/lib/use-hold";

export interface SkinVariantOffer {
  entry: EmojiEntry;
  // The button the skin tones are offered next to.
  anchor: HTMLButtonElement;
}

interface SkinVariants {
  // The emoji whose skin tones are on offer; null: none.
  offer: SkinVariantOffer | null;
  // Offers the skin tones of the emoji this element is the button of, if it has any.
  open: (target: EventTarget | null) => boolean;
  close: () => void;
  // For the element around the emoji buttons.
  handlers: ReturnType<typeof useHold>;
}

// Offers the skin tones of one emoji next to it: after a right click, the context-menu key and a long press with a
// finger or a pen (`useHold`); the keyboard shortcut calls `open` itself. The buttons say through `data-toned` which
// emoji have skin tones; any other keeps what the browser does there.
export function useSkinVariants(entries: readonly EmojiEntry[]): SkinVariants {
  const [offer, setOffer] = useState<SkinVariantOffer | null>(null);
  const byEmoji = useMemo(() => new Map(entries.map((entry) => [entry.emoji, entry])), [entries]);

  const open = (target: EventTarget | null): boolean => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>("button[data-toned]") : null;
    const entry = button === null ? undefined : byEmoji.get(button.dataset.id ?? "");
    if (button === null || entry === undefined) {
      return false;
    }
    setOffer({ entry, anchor: button });
    return true;
  };

  return { offer, open, close: () => setOffer(null), handlers: useHold(open) };
}
