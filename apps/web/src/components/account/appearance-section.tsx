import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useAnimatedEmojiSetting } from "@/components/emoji/animated-emoji-setting";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { ColorScheme } from "@/types";
import { useColorScheme } from "./use-color-scheme";

const SCHEMES = [
  { scheme: "system", Icon: Monitor },
  { scheme: "light", Icon: Sun },
  { scheme: "dark", Icon: Moon },
] as const satisfies readonly { scheme: ColorScheme; Icon: unknown }[];

// Light or dark for the account, and whether animated emoji move. A choice applies and saves at once; the colour scheme
// in use is pressed and carries a check mark, since the border alone would not say so.
export function AppearanceSection() {
  const texts = useMessages().profile.appearance;
  const { scheme, choose, pending } = useColorScheme();
  const emoji = useAnimatedEmojiSetting();
  return (
    <Section title={texts.title} description={texts.text} testId="profile-appearance">
      <fieldset aria-busy={pending} className="flex flex-wrap gap-2">
        <legend className="sr-only">{texts.title}</legend>
        {SCHEMES.map(({ scheme: value, Icon }) => (
          <Button
            key={value}
            variant="secondary"
            aria-pressed={scheme === value}
            onClick={() => choose(value)}
            className="aria-pressed:border-control aria-pressed:bg-surface-raised"
            data-testid="color-scheme"
            data-scheme={value}
          >
            <Icon aria-hidden="true" />
            {texts.schemes[value]}
            {scheme === value && <Check aria-hidden="true" />}
          </Button>
        ))}
      </fieldset>
      <ul className="flex flex-col rounded-surface border border-border">
        <SettingSwitch
          label={texts.animatedEmoji.label}
          hint={texts.animatedEmoji.hint}
          lock={emoji.unknown ? texts.animatedEmoji.unknown : null}
          lockCode={emoji.unknown ? "unknown" : null}
          checked={emoji.on}
          onCheckedChange={emoji.turn}
          testId="animated-emoji"
        />
      </ul>
    </Section>
  );
}
