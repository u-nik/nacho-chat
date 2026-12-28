import { useQuery } from "@tanstack/react-query";
import { conversationQueries } from "@/lib/queries/conversations";
import { type OwnChannel, ownChannels } from "@/lib/workflows";
import type { ConversationList, Space } from "@/types";

const selectChannels = (list: ConversationList): OwnChannel[] => ownChannels(list.items);

// The channels a step offers to choose, by name; undefined until the sidebar has loaded the person's list, which it
// holds and this only reads.
export function useOwnChannels(space: Space): OwnChannel[] | undefined {
  const { data } = useQuery({ ...conversationQueries.list(space.id), enabled: false, select: selectChannels });
  return data;
}
