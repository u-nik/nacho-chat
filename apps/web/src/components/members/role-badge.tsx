import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { CustomRole, Role } from "@/types";
import { RoleIcon } from "./role-icon";

interface RoleBadgeProps {
  role: Role;
  // The role of the Space the member has instead of `member`: its name is what everybody knows it by.
  customRole?: CustomRole | null | undefined;
  // The name in full, on more than one line if it needs them, where a list cuts it off: a finger reaches no `title`.
  full?: boolean;
}

export function RoleBadge({ role, customRole, full = false }: RoleBadgeProps) {
  const messages = useMessages();
  const own = customRole ?? null;
  return (
    <Badge
      variant={role === "member" && own === null ? "muted" : "neutral"}
      className={full ? "max-w-full shrink whitespace-normal wrap-anywhere" : "max-w-40"}
      title={full ? undefined : own?.name}
      data-testid="member-role"
      data-role={role}
      data-role-id={own?.id}
    >
      <RoleIcon role={own === null ? role : null} />
      <span className={full ? undefined : "truncate"}>{own?.name ?? messages.roles[role]}</span>
    </Badge>
  );
}
