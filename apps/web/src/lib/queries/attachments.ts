import type { QueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import { attachmentPlaces, discardAttachments } from "@/lib/attachment-store";
import type { AttachmentPlace } from "@/lib/attachments";
import { clipPlaces, discardClips } from "@/lib/clip-recorder";
import { hasComposer } from "@/lib/posting";
import { isObserved } from "./changes";
import { conversationQueries } from "./conversations";
import { spaceQueries } from "./spaces";

// Whether the place still has a composer for the person. The Space's list counts only while someone shows it: then
// events keep it current. Otherwise this asks the server.
async function stillHasComposer(
  queryClient: QueryClient,
  { spaceId, conversationId, inThread }: AttachmentPlace,
): Promise<boolean> {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  const space = spaces?.items.find((entry) => entry.id === spaceId);
  if (spaces !== undefined && (space === undefined || space.deletion != null)) {
    return false;
  }
  const listKey = conversationQueries.list(spaceId).queryKey;
  const list = isObserved(queryClient, listKey) ? queryClient.getQueryData(listKey) : undefined;
  if (list !== undefined) {
    return hasComposer(
      list.items.find((entry) => entry.id === conversationId),
      inThread,
    );
  }
  try {
    const detail = conversationQueries.detail(spaceId, conversationId);
    return hasComposer(await queryClient.fetchQuery({ ...detail, staleTime: 0 }), inThread);
  } catch (error) {
    // If it no longer exists for the person, it has no composer. If only the fetch fails, the files stay.
    return !hasErrorCode(error, "not_found") && !hasErrorCode(error, "forbidden");
  }
}

// Discards files and clips on composers that no longer exist: the conversation is archived or deleted, the person no
// longer belongs to it or its Space, or may no longer post there. Otherwise they would hold up the reload to a new build
// forever.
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
