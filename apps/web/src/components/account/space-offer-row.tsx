import type { ReactNode } from "react";
import { SpaceIcon } from "@/components/space/space-icon";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { InvitedSpace } from "@/types";

interface SpaceOfferRowProps {
  space: InvitedSpace;
  // Why it is offered, a line of text each.
  children: ReactNode;
  // Joining any Space of the list disables all of them; `joining` is this one.
  busy: boolean;
  joining: boolean;
  onJoin: () => void;
  testId: string;
  role?: string;
}

// A Space the person can join with one click, by name and icon, for the dialog in the Space rail and the start page.
export function SpaceOfferRow({ space, children, busy, joining, onJoin, testId, role }: SpaceOfferRowProps) {
  const texts = useMessages().accountInvitations;
  return (
    <li className="flex items-center gap-3 p-3" data-testid={testId} data-space-name={space.name} data-role={role}>
      <SpaceIcon id={null} name={space.name} icon={space.icon} src={space.iconUrl} />
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-label">{space.name}</p>
        {children}
      </div>
      <Button
        size="sm"
        aria-label={texts.acceptSpace({ space: space.name })}
        disabled={busy}
        aria-busy={joining}
        onClick={onJoin}
        data-testid={`${testId}-accept`}
      >
        {texts.accept}
      </Button>
    </li>
  );
}
