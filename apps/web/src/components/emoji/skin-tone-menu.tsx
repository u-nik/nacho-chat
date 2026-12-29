import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SKIN_TONE_SAMPLES, SKIN_TONES } from "@/lib/emoji";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { EmojiSkinTone } from "@/types";

interface SkinToneMenuProps {
  tone: EmojiSkinTone;
  // The choice is on its way to the server.
  pending: boolean;
  onChoose: (tone: EmojiSkinTone) => void;
}

// The preferred skin tone in the picker's header: the hand shows the choice, the button's name states it.
export function SkinToneMenu({ tone, pending, onChoose }: SkinToneMenuProps) {
  const texts = useMessages().emoji.skinTone;
  const label = texts.label({ tone: texts.tones[tone] });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        className={cn(buttonVariants({ variant: "ghost", size: "iconLg" }), "shrink-0 text-title")}
        data-testid="emoji-skin-tone"
        data-tone={tone}
      >
        <span aria-hidden="true">{SKIN_TONE_SAMPLES[tone]}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="emoji-skin-tone-content">
        <DropdownMenuLabel>{texts.title}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={tone}
          onValueChange={(value) => {
            // The value comes back as text; only one of the offered tones is accepted.
            const next = SKIN_TONES.find((entry) => entry === value);
            if (next !== undefined) {
              onChoose(next);
            }
          }}
        >
          {SKIN_TONES.map((entry) => (
            <DropdownMenuRadioItem
              key={entry}
              value={entry}
              disabled={pending}
              data-testid="emoji-skin-tone-option"
              data-tone={entry}
            >
              <span aria-hidden="true" className="text-title">
                {SKIN_TONE_SAMPLES[entry]}
              </span>
              {texts.tones[entry]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
