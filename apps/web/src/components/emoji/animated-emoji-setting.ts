import { createContext } from "react";

// Whether animated emoji of the Space move at all (specification 3.28). AnimatedEmojiSettingProvider sets it for the
// whole app; without it, and until the account has answered, they stand still.
export const PlaysAnimatedEmojiContext = createContext(false);
