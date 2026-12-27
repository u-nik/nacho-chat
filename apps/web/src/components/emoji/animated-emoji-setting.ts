import { createContext, useContext } from "react";

// Whether animated emoji of the Space move at all (specification 3.28). AnimatedEmojiSettingProvider sets it for the
// whole app; without it, and until the account has answered, they stand still.
export const PlaysAnimatedEmojiContext = createContext(false);

// "Play animated emoji" for the profile.
export interface AnimatedEmojiSetting {
  // What the switch shows: on unless the account keeps something else.
  on: boolean;
  // The account could not be asked: emoji stand still, and nothing can be changed.
  unknown: boolean;
  // false: nothing changes, because an earlier change is on its way or the account has not answered.
  turn: (on: boolean) => boolean;
}

export const AnimatedEmojiSettingContext = createContext<AnimatedEmojiSetting | null>(null);

export function useAnimatedEmojiSetting(): AnimatedEmojiSetting {
  const setting = useContext(AnimatedEmojiSettingContext);
  if (setting === null) {
    throw new Error("useAnimatedEmojiSetting outside AnimatedEmojiSettingProvider");
  }
  return setting;
}
