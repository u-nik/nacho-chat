import { useQuery } from "@tanstack/react-query";
import { memberQueries } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// The person's role in the Space by its name. The list of Spaces does not name a role that the Space made; the person's
// own entry does, which their status next to it loads anyway.
export function OwnRole({ space }: { space: Space }) {
  const messages = useMessages();
  const { memberId, role } = space.membership;
  const own = useQuery(memberQueries.one(space.id, memberId));
  const name = role === "member" ? own.data?.customRole?.name : undefined;
  return (
    <span className="truncate" data-testid="own-role">
      {name ?? messages.roles[role]}
    </span>
  );
}
