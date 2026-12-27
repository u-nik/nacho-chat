import { Crown, Luggage, ShieldCheck, Tag, UserRound } from "lucide-react";
import type { Role } from "@/types";

const ICONS = {
  owner: Crown,
  admin: ShieldCheck,
  member: UserRound,
  guest: Luggage,
} satisfies Record<Role, unknown>;

// The icon of a role: one for each of the four every Space has, and one for all of its own (null). Its name is next to it.
export function RoleIcon({ role }: { role: Role | null }) {
  const Icon = role === null ? Tag : ICONS[role];
  return <Icon aria-hidden="true" className="size-4 shrink-0" />;
}
