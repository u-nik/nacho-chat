import { Bot } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { MemberKind } from "@/types";

// The mark of a bot (3.22), wherever a member appears: a member without an account that a script acts as. A person
// carries none; neither does a member of a pod of the previous release, which names no kind.
export function BotBadge({ kind }: { kind: MemberKind | undefined }) {
  const messages = useMessages();
  if (kind !== "bot") {
    return null;
  }
  return (
    <Badge variant="muted" data-testid="bot-badge">
      <Bot aria-hidden="true" />
      {messages.members.bot}
    </Badge>
  );
}
