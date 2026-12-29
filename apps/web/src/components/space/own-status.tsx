import { CircleX, Moon, SmilePlus, Sun } from "lucide-react";
import { useId } from "react";
import { CustomStatusEmoji } from "@/components/members/custom-status-emoji";
import { PresenceIcon } from "@/components/members/presence-icon";
import { useCustomStatus } from "@/components/members/use-custom-status";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { showOverlay } from "@/lib/overlays";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useOwnCustomStatus } from "./use-own-custom-status";
import { useSetAway } from "./use-set-away";

// The person's own presence in this Space and the status they gave themselves, as the button of a menu that changes
// both. What is shown of the presence is the person's own setting, not what the server currently holds: whoever clicks
// here is present. With a status, its text stands in place of the word for the presence, which the icon still says.
export function OwnStatus({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.presence.own;
  const { setAway, pending } = useSetAway(space);
  const own = useOwnCustomStatus(space);
  const view = useCustomStatus(own.status);
  const { away, memberId } = space.membership;
  const current = away ? texts.away : texts.active;
  const hintId = useId();
  const label = texts.menu({ status: view === null ? current : `${current}, ${view.label}` });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={view === null ? (away ? texts.awayHint : texts.activeHint) : label}
        className="inline-flex min-w-0 touch-target-down items-center gap-1 rounded-control text-caption text-muted transition-colors hover:text-foreground"
        data-testid="own-status"
        data-away={away}
        data-emoji={view?.status.emoji}
        data-text={view?.status.text}
      >
        <PresenceIcon status={away ? "away" : "online"} memberId={memberId} />
        {view !== null && <CustomStatusEmoji emoji={view.status.emoji} customEmoji={view.status.customEmoji} />}
        <span className="truncate">{view === null || view.status.text === "" ? current : view.status.text}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" data-testid="own-status-menu">
        {view !== null && (
          <DropdownMenuLabel className="flex flex-col" data-testid="own-status-current">
            <span className="flex items-baseline gap-2 text-label text-foreground">
              <CustomStatusEmoji emoji={view.status.emoji} customEmoji={view.status.customEmoji} />
              {view.status.text !== "" && <span className="min-w-0 break-words">{view.status.text}</span>}
            </span>
            {view.until !== null && <span>{view.until}</span>}
            {own.pausing && <span>{messages.presence.paused}</span>}
          </DropdownMenuLabel>
        )}
        <DropdownMenuItem onSelect={() => showOverlay("status")} data-testid="own-status-set">
          <SmilePlus aria-hidden="true" />
          {view === null ? messages.customStatus.set : messages.customStatus.change}
        </DropdownMenuItem>
        {view !== null && (
          <DropdownMenuItem disabled={own.clearing} onSelect={own.clear} data-testid="own-status-clear">
            <CircleX aria-hidden="true" />
            {messages.customStatus.clear}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          // A second change while the first is under way would only undo it.
          disabled={pending}
          onSelect={() => setAway(!away)}
          aria-describedby={hintId}
          data-testid="own-status-away"
        >
          {away ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          <span className="flex min-w-0 flex-col py-1">
            {away ? texts.setActive : texts.setAway}
            <span id={hintId} className="text-caption text-muted">
              {away ? texts.activeHint : texts.awayHint}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
