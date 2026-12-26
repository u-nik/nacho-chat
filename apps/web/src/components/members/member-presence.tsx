import type { ReactNode } from "react";
import { usePresence } from "@/lib/realtime/use-presence";
import { PausedMark } from "./paused-mark";
import { PresenceIcon } from "./presence-icon";

interface MemberPresenceProps {
  spaceId: string;
  memberId: string;
  // What is shown while the presence is unknown: without a connection and before the server's first response.
  fallback?: ReactNode;
  // As a disc at an avatar's corner (PresenceIcon).
  badge?: boolean;
  className?: string;
}

// A member's presence, as long as it is visible here: the tab asks the server only about those. Next to it stands the
// mark of paused notifications; the disc at an avatar's corner has no room for it, there it goes behind the name
// (PausedMark).
export function MemberPresence({ spaceId, memberId, fallback = null, badge = false, className }: MemberPresenceProps) {
  const status = usePresence(spaceId, memberId);
  if (status === null) {
    return fallback;
  }
  return (
    <>
      <PresenceIcon
        status={status}
        memberId={memberId}
        badge={badge}
        {...(className === undefined ? {} : { className })}
      />
      {!badge && <PausedMark spaceId={spaceId} memberId={memberId} />}
    </>
  );
}
