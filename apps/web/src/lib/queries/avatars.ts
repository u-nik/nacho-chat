import type { QueryClient } from "@tanstack/react-query";
import { acknowledgementKeys } from "./acknowledgements";
import { reloadUnder } from "./changes";
import { conversationKeys } from "./conversations";
import { memberKeys } from "./members";
import { messageKeys } from "./messages";
import { pinKeys } from "./pins";
import { reactionKeys } from "./reactions";
import { savedKeys } from "./saved";
import { threadKeys } from "./threads";

// What shows people with their picture (`avatarUrl` on Member and MemberRef): histories, replies and root messages of
// threads, pinned and saved messages, who reacted or acknowledged, the members of Space and channel including searches
// in them, the conversation lists with the participants of direct messages.
const WITH_AVATARS = [
  messageKeys.histories(),
  threadKeys.replies(),
  threadKeys.details(),
  pinKeys.all(),
  savedKeys.lists(),
  reactionKeys.all(),
  acknowledgementKeys.all(),
  memberKeys.lists(),
  conversationKeys.memberLists(),
  conversationKeys.lists(),
];

// A picture has changed, and no event says so. Account, Spaces and counters stay as they are.
export function reloadAvatars(queryClient: QueryClient): void {
  reloadUnder(queryClient, WITH_AVATARS);
}
