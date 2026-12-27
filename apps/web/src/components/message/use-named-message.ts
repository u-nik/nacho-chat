import { useQueries, useQuery } from "@tanstack/react-query";
import { MEMBER_REFERENCE_STALE_MS } from "@/constants/chat";
import { type Named, unnamedMembers, withKnownNames } from "@/lib/message-edit";
import { groupQueries } from "@/lib/queries/groups";
import { memberQueries } from "@/lib/queries/members";

// A message that stands in one line, with the names its text refers to (the one a reply answers, the last of a direct
// message). What an event brings names only the members of the conversation and no group; the rest comes from where a
// mention in a message's text gets it too (Mention): the server is asked for a member, the Space's groups are there
// already.
export function useNamedMessage<M extends Named>(spaceId: string, message: M): M {
  const members = useQueries({
    queries: unnamedMembers(message).map((id) => ({
      ...memberQueries.one(spaceId, id),
      staleTime: MEMBER_REFERENCE_STALE_MS,
      retry: false,
      // Whatever was asked for once in vain, the next row with the same mention does not ask for again.
      retryOnMount: false,
    })),
    combine: (results) => results.flatMap(({ data }) => (data === undefined ? [] : [data])),
  });
  // Read only: the sidebar and the list of all direct messages keep the groups loaded; a guest has none, and the text
  // stays as it is.
  const { data: groups } = useQuery({ ...groupQueries.list(spaceId), enabled: false });
  return withKnownNames(message, {
    member: (id) => members.find((entry) => entry.id === id)?.name ?? null,
    group: (id) => groups?.items.find((entry) => entry.id === id)?.handle ?? null,
  });
}
