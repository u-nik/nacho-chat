import type { QueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import { attachmentPlaces, discardAttachments } from "@/lib/attachment-store";
import type { AttachmentPlace } from "@/lib/attachments";
import { clipPlaces, discardClips } from "@/lib/clip-recorder";
import { placeOf } from "@/lib/message-drafts";
import { hasComposer } from "@/lib/posting";
import { isInUse } from "@/lib/spaces";
import { isObserved } from "./changes";
import { conversationQueries } from "./conversations";
import { spaceQueries } from "./spaces";
import { threadQueries } from "./threads";

// Whether the place still has a composer for the person. The Space's list counts only while someone shows it: then
// events keep it current. Otherwise this asks the server, as it does for a thread, which goes with the message it begins
// with (3.35).
async function stillHasComposer(
  queryClient: QueryClient,
  { key, spaceId, conversationId, inThread }: AttachmentPlace,
): Promise<boolean> {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  const space = spaces?.items.find((entry) => entry.id === spaceId);
  if (spaces !== undefined && (space === undefined || !isInUse(space))) {
    return false;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
  const { threadRootId } = placeOf(key);
  try {
    const conversation =
      list === undefined
        ? await queryClient.fetchQuery({ ...conversationQueries.detail(spaceId, conversationId), staleTime: 0 })
        : list.items.find((entry) => entry.id === conversationId);
    if (!hasComposer(conversation, inThread)) {
      return false;
    }
    if (threadRootId !== null) {
      await queryClient.fetchQuery({
        ...threadQueries.detail(spaceId, conversationId, threadRootId),
        staleTime: 0,
      });
    }
    return true;
  } catch (error) {
    // If it no longer exists for the person, it has no composer. If only the fetch fails, the files stay.
    return !hasErrorCode(error, "not_found") && !hasErrorCode(error, "forbidden");
  }
}

// Discards files and clips on composers that no longer exist: the conversation is archived or deleted, the thread is
// gone, the person no longer belongs to the conversation or its Space, or may no longer post there. Otherwise they would
// hold up the reload to a new build forever.
export async function dropOrphanedAttachments(queryClient: QueryClient): Promise<void> {
  const places = new Map([...attachmentPlaces(), ...clipPlaces()].map((place) => [place.key, place]));
  const gone = new Set<string>();
  for (const place of places.values()) {
    if (!(await stillHasComposer(queryClient, place))) {
      gone.add(place.key);
    }
  }
  if (gone.size > 0) {
    discardAttachments(gone);
    discardClips(gone);
  }
}
