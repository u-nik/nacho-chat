import { Avatar } from "@/components/account/avatar";
import type { MemberRef } from "@/types";

// Who is in a call, as a row of small pictures; the names are in their tooltips.
export function CallPeople({ people }: { people: readonly MemberRef[] }) {
  return (
    <ul className="flex -space-x-1" data-testid="call-people">
      {people.map((member) => (
        <li key={member.id} title={member.name} data-member-id={member.id}>
          <Avatar
            id={member.id}
            name={member.name}
            src={member.avatarUrl ?? null}
            size="xs"
            className="ring-2 ring-surface"
          />
        </li>
      ))}
    </ul>
  );
}
