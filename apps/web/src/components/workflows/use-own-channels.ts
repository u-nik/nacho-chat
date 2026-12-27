import { useQuery } from "@tanstack/react-query";
import { canPost } from "@/lib/posting";
import { conversationQueries } from "@/lib/queries/conversations";
import type { ConversationList, Space } from "@/types";

export interface OwnChannel {
  id: string;
  name: string;
  // Whether the person may post there (3.5): only then do they let a workflow send into it.
  canPost: boolean;
}

// The person's channels that can take the bot of a workflow: those they belong to, not archived (3.25).
const selectChannels = (list: ConversationList): OwnChannel[] =>
  list.items
    .filter(
      (entry) =>
        (entry.kind === "public" || entry.kind === "private") && entry.membership !== null && entry.archivedAt === null,
    )
    .map((entry) => ({ id: entry.id, name: entry.name ?? "", canPost: canPost(entry) }))
    .sort((a, b) => a.name.localeCompare(b.name));

// The channels a step offers to choose, by name; undefined until the sidebar has loaded the person's list, which it
// holds and this only reads.
export function useOwnChannels(space: Space): OwnChannel[] | undefined {
  const { data } = useQuery({ ...conversationQueries.list(space.id), enabled: false, select: selectChannels });
  return data;
}
