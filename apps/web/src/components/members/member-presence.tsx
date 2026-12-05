import type { ReactNode } from "react";
import { usePresence } from "@/lib/realtime/use-presence";
import { PresenceIcon } from "./presence-icon";

interface MemberPresenceProps {
  spaceId: string;
  memberId: string;
  // Was steht, solange der Status unbekannt ist: ohne Verbindung und vor der ersten Antwort des Servers.
  fallback?: ReactNode;
  className?: string;
}

// Der Status eines Mitglieds, solange es hier zu sehen ist: Nur nach denen fragt der Tab den Server.
export function MemberPresence({ spaceId, memberId, fallback = null, className }: MemberPresenceProps) {
  const status = usePresence(spaceId, memberId);
  if (status === null) {
    return fallback;
  }
  return <PresenceIcon status={status} memberId={memberId} {...(className === undefined ? {} : { className })} />;
}
