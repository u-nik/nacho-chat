import { useQueries, useQuery } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { channelLookups } from "@/lib/mentions";
import { conversationQueries } from "@/lib/queries/conversations";
import type { ConversationList } from "@/types";

const selectNames = (list: ConversationList) => list.items.map((entry) => ({ id: entry.id, name: entry.name }));

// The names of channels by ID: the person's own list knows theirs; the others are looked up together, a page of IDs per
// call (specification 3.9). A string is the name, null a channel the person cannot see or that is gone, undefined one
// whose name is not known (yet): still loading, or its lookup failed.
export function useChannelNames(spaceId: string, ids: readonly string[]): (id: string) => string | null | undefined {
  // Read only: the sidebar holds the list of the person's conversations.
  const { data: listed } = useQuery({ ...conversationQueries.list(spaceId), enabled: false, select: selectNames });
  const known = new Map((listed ?? []).map((entry) => [entry.id, entry.name ?? ""]));
  const lookups =
    listed === undefined ? [] : channelLookups([...new Set(ids)].sort(), new Set(known.keys()), LIMITS.pageSizeMax);
  const answers = useQueries({ queries: lookups.map((lookup) => conversationQueries.references(spaceId, lookup)) });
  return (id) => {
    const own = known.get(id);
    if (own !== undefined) {
      return own;
    }
    const index = lookups.findIndex((lookup) => lookup.includes(id));
    const found = index < 0 ? undefined : answers[index]?.data;
    if (found === undefined) {
      return undefined;
    }
    return found.items.find((entry) => entry.id === id)?.name ?? null;
  };
}
