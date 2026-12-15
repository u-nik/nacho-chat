import { useQuery } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { conversationQueries } from "@/lib/queries/conversations";
import type { ConversationList } from "@/types";

const selectNames = (list: ConversationList) => list.items.map((entry) => ({ id: entry.id, name: entry.name }));

// The names of channels by ID: the person's own list knows theirs; the others are looked up together, in one call
// (specification 3.9). A string is the name, null a channel the person cannot see or that is gone, undefined one whose
// name is not known yet.
export function useChannelNames(spaceId: string, ids: readonly string[]): (id: string) => string | null | undefined {
  // Read only: the sidebar holds the list of the person's conversations.
  const { data: listed } = useQuery({ ...conversationQueries.list(spaceId), enabled: false, select: selectNames });
  const known = new Map((listed ?? []).map((entry) => [entry.id, entry.name ?? ""]));
  const lookup = [...new Set(ids)]
    .filter((id) => !known.has(id))
    .sort()
    .slice(0, LIMITS.pageSizeMax);
  const { data: found } = useQuery({
    ...conversationQueries.references(spaceId, lookup),
    enabled: listed !== undefined && lookup.length > 0,
  });
  return (id) => {
    const own = known.get(id);
    if (own !== undefined) {
      return own;
    }
    if (found === undefined || !lookup.includes(id)) {
      return undefined;
    }
    return found.items.find((entry) => entry.id === id)?.name ?? null;
  };
}
