import type { QueryClient } from "@tanstack/react-query";
import { reloadUnder } from "./changes";
import { conversationKeys } from "./conversations";
import { memberKeys } from "./members";
import { messageKeys } from "./messages";
import { reactionKeys } from "./reactions";
import { threadKeys } from "./threads";

// Was Personen mit ihrem Bild zeigt (`avatarUrl` an Member und MemberRef): Verläufe, Antworten und Ausgangsnachrichten von Threads, wer reagiert hat, die Mitglieder von Space und Channel samt Suche darin, die Konversationslisten mit den Teilnehmern der Direktnachrichten.
const WITH_AVATARS = [
  messageKeys.histories(),
  threadKeys.replies(),
  threadKeys.details(),
  reactionKeys.all(),
  memberKeys.lists(),
  conversationKeys.memberLists(),
  conversationKeys.lists(),
];

// Ein Bild hat sich geändert, und kein Event sagt es. Account, Spaces und Zähler bleiben, wie sie sind.
export function reloadAvatars(queryClient: QueryClient): void {
  reloadUnder(queryClient, WITH_AVATARS);
}
