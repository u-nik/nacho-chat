import { createContext, use } from "react";

// Whether names and pictures open the profile card here. Not in the preview of a message that is being forwarded: it
// shows what goes out, and the card would lead out of a form. Nor beside input that is not saved, or in the text of a
// link.
export const ProfileTriggersContext = createContext(true);

export function useProfileTriggers(): boolean {
  return use(ProfileTriggersContext);
}
