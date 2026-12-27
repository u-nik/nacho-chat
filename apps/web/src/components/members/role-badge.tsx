import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { CustomRole, Role } from "@/types";
import { RoleIcon } from "./role-icon";

interface RoleBadgeProps {
  role: Role;
  // The role of the Space the member has instead of `member`: its name is what everybody knows it by.
  customRole?: CustomRole | null | undefined;
}

export function RoleBadge({ role, customRole }: RoleBadgeProps) {
  const messages = useMessages();
  const own = customRole ?? null;
  return (
    <Badge
      variant={role === "member" && own === null ? "muted" : "neutral"}
      className="max-w-40"
      title={own?.name}
      data-testid="member-role"
      data-role={role}
      data-role-id={own?.id}
    >
      <RoleIcon role={own === null ? role : null} />
      <span className="truncate">{own?.name ?? messages.roles[role]}</span>
    </Badge>
  );
}
