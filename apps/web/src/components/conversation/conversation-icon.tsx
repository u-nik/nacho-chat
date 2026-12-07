import { Hash, Lock, UserRound, UsersRound } from "lucide-react";
import type { ConversationKind } from "@/types";

const ICONS = {
  public: Hash,
  private: Lock,
  dm: UserRound,
  group_dm: UsersRound,
} satisfies Record<ConversationKind, unknown>;

// The icon for the kind of conversation; the text next to it says what it means.
export function ConversationIcon({ kind, className }: { kind: ConversationKind; className?: string }) {
  const Icon = ICONS[kind];
  return <Icon aria-hidden="true" className={className} />;
}
