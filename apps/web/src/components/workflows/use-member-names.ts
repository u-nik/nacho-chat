import { useQueries } from "@tanstack/react-query";
import { memberLabel } from "@/lib/members";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";

// The names of members by ID, each loaded once, also of a removed member: a step names its recipient by ID only. Null
// while a name is not known.
export function useMemberNames(spaceId: string, ids: readonly string[]): (id: string) => string | null {
  const messages = useMessages();
  const unique = [...new Set(ids)];
  const results = useQueries({ queries: unique.map((id) => memberQueries.one(spaceId, id)) });
  const names = new Map<string, string>();
  for (const [index, result] of results.entries()) {
    const id = unique[index];
    if (id !== undefined && result.data !== undefined) {
      names.set(id, memberLabel(result.data, messages.members.deletedAccount));
    }
  }
  return (id) => names.get(id) ?? null;
}
