import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ANIMATED_EMOJI_SETTING, playsAnimatedEmoji } from "@/lib/custom-emoji";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import { PlaysAnimatedEmojiContext } from "./animated-emoji-setting";

// Reads "Play animated emoji" once for the whole app: a change applies to every emoji on the page as soon as the account
// has taken it, as with the colour scheme.
export function AnimatedEmojiSettingProvider({ children }: { children: ReactNode }) {
  const setting = useQuery(clientSettingQueries.one(ANIMATED_EMOJI_SETTING));
  return (
    <PlaysAnimatedEmojiContext value={setting.data !== undefined && playsAnimatedEmoji(setting.data.value)}>
      {children}
    </PlaysAnimatedEmojiContext>
  );
}
