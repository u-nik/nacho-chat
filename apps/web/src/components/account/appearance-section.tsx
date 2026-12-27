import { Check, Monitor, Moon, Sun } from "lucide-react";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { ANIMATED_EMOJI_SETTING, playsAnimatedEmoji } from "@/lib/custom-emoji";
import { useMessages } from "@/messages";
import type { ColorScheme } from "@/types";
import { useClientSetting } from "./use-client-setting";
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
  // Opening the profile asks again after a failure, because the section reads the setting itself.
  const animated = useClientSetting(ANIMATED_EMOJI_SETTING, texts.animatedEmoji.failed);
  const unknown = animated.state === "unknown";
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
          lock={unknown ? texts.animatedEmoji.unknown : null}
          lockCode={unknown ? "unknown" : null}
          waiting={!unknown && !animated.changeable}
          checked={!unknown && playsAnimatedEmoji(animated.value)}
          onCheckedChange={animated.change}
          testId="animated-emoji"
        />
      </ul>
    </Section>
  );
}
