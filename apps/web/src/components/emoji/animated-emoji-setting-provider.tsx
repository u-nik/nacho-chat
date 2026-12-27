import type { ReactNode } from "react";
import { useClientSetting } from "@/components/account/use-client-setting";
import { ANIMATED_EMOJI_SETTING, playsAnimatedEmoji } from "@/lib/custom-emoji";
import { useMessages } from "@/messages";
import { AnimatedEmojiSettingContext, PlaysAnimatedEmojiContext } from "./animated-emoji-setting";

// Holds "Play animated emoji" once for the whole app: a change applies at once to every emoji on the page.
export function AnimatedEmojiSettingProvider({ children }: { children: ReactNode }) {
  const texts = useMessages().profile.appearance.animatedEmoji;
  const { state, value, change } = useClientSetting(ANIMATED_EMOJI_SETTING, texts.failed);
  const unknown = state === "unknown";
  const on = !unknown && playsAnimatedEmoji(value);
  return (
    <AnimatedEmojiSettingContext value={{ on, unknown, turn: change }}>
      <PlaysAnimatedEmojiContext value={on && state === "known"}>{children}</PlaysAnimatedEmojiContext>
    </AnimatedEmojiSettingContext>
  );
}
