import type { CommandResult } from "../types";
import type { DraftPlace } from "./message-drafts.ts";

// Whether the server has deleted the draft with the command run at this place: with a message of the person's own there,
// as with any message (`/me`), or with the membership (`/leave`). What a command of the Space answers there comes from
// its bot and leaves the draft, and so does what the person says somewhere else (`/dm`).
export function takesDraft({ message, left }: CommandResult, place: DraftPlace, memberId: string): boolean {
  return (
    left === true ||
    (message !== undefined &&
      message.author.id === memberId &&
      message.conversationId === place.conversationId &&
      message.threadRootId === place.threadRootId)
  );
}
