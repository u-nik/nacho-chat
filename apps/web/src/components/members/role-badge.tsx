import { Crown, Luggage, ShieldCheck, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { Role, Schema } from "@/types";

const ICONS = {
  owner: Crown,
  admin: ShieldCheck,
  member: UserRound,
  guest: Luggage,
} satisfies Record<Role, unknown>;

interface RoleBadgeProps {
  role: Role;
  // The role of the Space the member has, if any (3.3): it goes by its own name, while `role` is "member".
  customRole?: Schema<"CustomRole"> | null | undefined;
}

export function RoleBadge({ role, customRole }: RoleBadgeProps) {
  const messages = useMessages();
  const Icon = ICONS[role];
  return (
    <Badge
      variant={role === "member" && customRole == null ? "muted" : "neutral"}
      // The name a Space gave its role can be too long for one line; it stands in full.
      className={customRole == null ? undefined : "max-w-full shrink whitespace-normal wrap-anywhere"}
      data-testid="member-role"
      data-role={role}
    >
      <Icon aria-hidden="true" />
      {customRole?.name ?? messages.roles[role]}
    </Badge>
  );
}
