import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface RolePeopleProps {
  space: Space;
  // The role as the member list filters by it (lib/roles.ts, roleKey).
  roleId: string;
  memberCount: number;
}

// Who has the role: the way to the member list, which shows them, or everybody as long as there is nobody to show.
export function RolePeople({ space, roleId, memberCount }: RolePeopleProps) {
  const texts = useMessages().roleEditor.page;
  const nobody = memberCount === 0;
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="role-people" data-members={memberCount}>
      {nobody && <p className="text-muted">{texts.nobody}</p>}
      <Link
        to="/s/$slug/members"
        params={{ slug: space.slug }}
        search={nobody ? {} : { role: roleId }}
        className={buttonVariants({ variant: "secondary" })}
        data-testid="role-people-link"
      >
        <Users aria-hidden="true" />
        {nobody ? texts.give : texts.showMembers({ count: memberCount })}
      </Link>
    </div>
  );
}
