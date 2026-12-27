import { Import } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { MemberKind } from "@/types";

// The mark next to the name of somebody of an imported workspace who is no member of the Space (3.34): only the author
// of what they wrote there. Nobody else carries it.
export function ImportedMark({ kind }: { kind: MemberKind | undefined }) {
  const messages = useMessages();
  if (kind !== "imported") {
    return null;
  }
  return (
    <Badge variant="muted" data-testid="imported-mark">
      <Import aria-hidden="true" />
      {messages.members.imported}
    </Badge>
  );
}
