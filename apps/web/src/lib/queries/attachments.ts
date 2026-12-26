import type { QueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import { attachmentConversations, discardAttachments } from "@/lib/attachment-store";
import { takesAttachments } from "@/lib/attachments";
import { clipConversations, discardClips } from "@/lib/clip-recorder";
import { isObserved } from "./changes";
import { conversationQueries } from "./conversations";
import { spaceQueries } from "./spaces";

// Whether the conversation still has a composer for the person. The Space's list counts only while someone shows it:
// then events keep it current. Otherwise this asks the server.
async function stillTakesAttachments(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
): Promise<boolean> {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  const space = spaces?.items.find((entry) => entry.id === spaceId);
  if (spaces !== undefined && (space === undefined || space.deletion != null)) {
    return false;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
  if (list !== undefined) {
    return takesAttachments(list.items.find((entry) => entry.id === conversationId));
  }
  try {
    const detail = conversationQueries.detail(spaceId, conversationId);
    return takesAttachments(await queryClient.fetchQuery({ ...detail, staleTime: 0 }));
  } catch (error) {
    // If it no longer exists for the person, it has no composer. If only the fetch fails, the files stay.
    return !hasErrorCode(error, "not_found") && !hasErrorCode(error, "forbidden");
  }
}

// Discards files and clips on composers that no longer exist: the conversation is archived or deleted, or the person no
// longer belongs to it or its Space. Otherwise they would hold up the reload to a new build forever.
export async function dropOrphanedAttachments(queryClient: QueryClient): Promise<void> {
  const found = [...attachmentConversations(), ...clipConversations()];
  const conversations = new Map(found.map((conversation) => [conversation.conversationId, conversation]));
  for (const { spaceId, conversationId } of conversations.values()) {
    if (!(await stillTakesAttachments(queryClient, spaceId, conversationId))) {
      discardAttachments(conversationId);
      discardClips(conversationId);
    }
  }
}
