import { Ban, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { spaceHolds } from "@/lib/administration";
import { useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";

// What keeps a Space from being used, one badge each: a suspended one can be deleted as well. Nothing for one in use.
export function SpaceState({ space }: { space: PlatformSpace }) {
  const texts = useMessages().administration.state;
  return spaceHolds(space).map((hold) => (
    <Badge
      key={hold}
      variant={hold === "suspended" ? "warning" : "danger"}
      data-testid="platform-space-state"
      data-state={hold}
    >
      {hold === "suspended" ? <Ban aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
      {texts[hold]}
    </Badge>
  ));
}
