import { type KeyboardEvent, useRef } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { EMOJI_VARIANT_COLUMNS } from "@/constants/chat";
import { arrowTarget, skinVariants } from "@/lib/emoji";
import { useMessages } from "@/messages";
import { EmojiButtons } from "./emoji-buttons";
import type { SkinVariantOffer } from "./use-skin-variants";

interface EmojiVariantsProps {
  // The emoji whose skin tones are on offer and the button they belong to; null: closed.
  offer: SkinVariantOffer | null;
  onPick: (emoji: string) => void;
  onClose: () => void;
}

// The skin tones of one emoji, next to its button in the picker. Escape closes only this layer and gives focus back to
// the button; whoever clicks or tabs elsewhere closes it too and keeps focus where they put it.
export function EmojiVariants({ offer, onPick, onClose }: EmojiVariantsProps) {
  const texts = useMessages().emoji.skinTone;
  const contentRef = useRef<HTMLDivElement>(null);
  // The offer that was left by a click or by focus elsewhere. A right click on another emoji closes one offer and opens
  // the next before the first has handed focus on, so the mark names the offer instead of being reset.
  const leftForElsewhere = useRef<SkinVariantOffer | null>(null);
  const options = offer === null ? [] : skinVariants(offer.entry);

  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const all = Array.from(contentRef.current?.querySelectorAll<HTMLButtonElement>("button[data-emoji]") ?? []);
    const target = arrowTarget(event.key, all.indexOf(event.currentTarget), all.length, EMOJI_VARIANT_COLUMNS);
    if (target !== null) {
      event.preventDefault();
      all[target]?.focus();
    }
  };

  return (
    <Popover
      open={offer !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <PopoverAnchor virtualRef={{ current: offer?.anchor ?? null }} />
      {offer !== null && (
        <PopoverContent
          ref={contentRef}
          side="top"
          aria-label={texts.variants(offer.entry.label)}
          className="w-auto p-2"
          // Lifting the finger after a long press focuses the emoji underneath it: that is no reason to close.
          onFocusOutside={(event) => {
            if (event.target === offer.anchor) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (!event.defaultPrevented) {
              leftForElsewhere.current = offer;
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // After a pick the whole picker closes, and its own way of handing focus on applies.
            if (leftForElsewhere.current !== offer && offer.anchor.isConnected) {
              offer.anchor.focus();
            }
          }}
          data-testid="emoji-variants"
        >
          <EmojiButtons
            options={options}
            columns={EMOJI_VARIANT_COLUMNS}
            tabStop={options[0]?.id ?? null}
            onPick={onPick}
            onKeyDown={move}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
