import { useQuery } from "@tanstack/react-query";
import { messageQueries } from "@/lib/queries/messages";
import type { ForwardedMessage, Message, Space } from "@/types";

// Where the original of a forwarded message stands, null for whoever cannot read it there. An event leaves that open
// (`origin`): then the message is read once, and until the answer it is undefined.
export function useForwardOrigin(space: Space, message: Message): ForwardedMessage["origin"] {
  const { forwarded } = message;
  const place = forwarded?.place ?? null;
  const open = forwarded?.origin === undefined && place !== null && place !== "other_space";
  const asked = useQuery({
    ...messageQueries.detail(space.id, message.conversationId, message.id),
    enabled: open,
    // Once: a row that scrolls back into view does not ask again.
    staleTime: Number.POSITIVE_INFINITY,
    // The kind of place says enough if the answer fails; the next row with it does not ask again.
    retry: false,
    retryOnMount: false,
  });
  if (open && asked.isPending) {
    return undefined;
  }
  return forwarded?.origin ?? asked.data?.forwarded?.origin ?? null;
}
