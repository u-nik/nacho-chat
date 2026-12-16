import { Crown, Luggage, ShieldCheck, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { Role } from "@/types";

const ICONS = {
  owner: Crown,
  admin: ShieldCheck,
  member: UserRound,
  guest: Luggage,
} satisfies Record<Role, unknown>;

export function RoleBadge({ role }: { role: Role }) {
  const messages = useMessages();
  const Icon = ICONS[role];
  return (
    <Badge variant={role === "member" ? "muted" : "neutral"} data-testid="member-role" data-role={role}>
      <Icon aria-hidden="true" />
      {messages.roles[role]}
    </Badge>
  );
}
