import { PresenceIcon } from "@/components/members/presence-icon";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useSetAway } from "./use-set-away";

// Der eigene Status in diesem Space und der Weg, sich von Hand abwesend zu melden. Gezeigt wird die eigene Angabe, nicht der Status, den der Server gerade führt: Wer hier klickt, ist da.
export function OwnStatus({ space }: { space: Space }) {
  const texts = useMessages().presence;
  const { setAway, pending } = useSetAway(space);
  const { away, memberId } = space.membership;
  const status = away ? "away" : "online";
  const label = texts.own.label(texts.status[status]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "ml-auto shrink-0")}
        data-testid="own-status"
        data-away={away}
      >
        <PresenceIcon status={status} memberId={memberId} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" data-testid="own-status-content">
        <DropdownMenuLabel>{texts.own.title}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={away ? "away" : "active"} onValueChange={(value) => setAway(value === "away")}>
          <DropdownMenuRadioItem value="active" disabled={pending} className="py-1" data-testid="own-status-active">
            <span className="flex flex-col">
              {texts.own.active}
              <span className="text-caption text-muted">{texts.own.activeHint}</span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="away" disabled={pending} className="py-1" data-testid="own-status-away">
            <span className="flex flex-col">
              {texts.own.away}
              <span className="text-caption text-muted">{texts.own.awayHint}</span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
