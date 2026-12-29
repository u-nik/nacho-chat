import { Building2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";

// The mark next to the name of somebody of another Space (3.27), wherever they appear: the name of their Space, as the
// bot's mark names what a bot is. null (`externalSpaceOf`) for everybody of this Space.
export function ExternalMark({ space }: { space: string | null }) {
  const texts = useMessages().members.external;
  if (space === null) {
    return null;
  }
  const name = space === "" ? texts.unnamed : space;
  return (
    <Badge variant="muted" className="max-w-48" data-testid="external-mark" data-space={space}>
      <Building2 aria-hidden="true" />
      <span aria-hidden="true" className="truncate">
        {name}
      </span>
      <span className="sr-only">{texts.of({ space: name })}</span>
    </Badge>
  );
}
