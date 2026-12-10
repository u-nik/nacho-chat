import { Luggage } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";

// The mark next to the name of a guest wherever others see the person, with the same icon as the role badge: everybody
// may know who is a guest. A server of the previous release does not mark guests (`guest` missing): it has none.
export function GuestMark({ guest }: { guest: boolean | undefined }) {
  const messages = useMessages();
  if (guest !== true) {
    return null;
  }
  return (
    <Badge variant="neutral" data-testid="guest-mark">
      <Luggage aria-hidden="true" />
      {messages.roles.guest}
    </Badge>
  );
}
