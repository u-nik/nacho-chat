import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { RoleIcon } from "@/components/members/role-icon";
import { useMessages } from "@/messages";
import type { Role, Space } from "@/types";

interface RoleRowProps {
  space: Space;
  // The role as the address names it (lib/roles.ts, roleKey).
  roleId: string;
  // Null for a role of the Space.
  builtIn: Role | null;
  name: string;
  description: string;
  memberCount: number;
}

// A role in the list: name, description and how many people have it. The row opens its page.
export function RoleRow({ space, roleId, builtIn, name, description, memberCount }: RoleRowProps) {
  const texts = useMessages().roleEditor;
  return (
    <li data-testid="role-row" data-role={roleId} data-name={name} data-members={memberCount}>
      <Link
        to="/s/$slug/roles/$roleId"
        params={{ slug: space.slug, roleId }}
        className="flex min-h-12 items-center gap-3 px-3 py-3 hover:bg-surface-raised"
        data-testid="role-link"
      >
        <span className="text-muted">
          <RoleIcon role={builtIn} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-label" data-testid="role-name">
            {name}
          </span>
          {description !== "" && <span className="text-caption break-words text-muted">{description}</span>}
        </span>
        <span className="shrink-0 text-caption text-muted" data-testid="role-members">
          {memberCount === 0 ? texts.nobody : texts.people({ count: memberCount })}
        </span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </Link>
    </li>
  );
}
