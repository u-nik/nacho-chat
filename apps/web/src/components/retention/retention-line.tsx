import { type KeptFor, keptFor } from "@/lib/retention";
import type { Conversation, Space } from "@/types";
import { useRetentionLine } from "./use-retention-line";

interface RetentionLineProps {
  space: Space;
  conversation: Conversation;
  testId: string;
}

// What everybody in a conversation can see of its retention (specification 3.35); nothing while its messages are kept
// forever.
export function RetentionLine({ space, conversation, testId }: RetentionLineProps) {
  const line = useRetentionLine();
  const kept: KeptFor = keptFor(space, conversation, Date.now());
  if (kept.days === null && kept.next === null) {
    return null;
  }
  return (
    <p className="text-caption text-muted" data-testid={testId} data-days={kept.days ?? undefined}>
      {line(kept)}
    </p>
  );
}
