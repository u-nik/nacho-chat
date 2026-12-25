import { MessageSquareShare } from "lucide-react";
import { useMessages } from "@/messages";

interface AlsoSentMarkProps {
  // The conversation is a channel, not a direct message.
  channel: boolean;
  // The server has not confirmed the reply yet.
  pending?: boolean;
}

// The mark on a reply in its thread that was also sent to the conversation (specification 3.8).
export function AlsoSentMark({ channel, pending = false }: AlsoSentMarkProps) {
  const texts = useMessages().thread.also;
  return (
    <p className="flex min-w-0 items-center gap-1 text-caption text-muted" data-testid="message-also-sent">
      <MessageSquareShare aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">
        {pending
          ? channel
            ? texts.goesToChannel
            : texts.goesDirect
          : channel
            ? texts.sentToChannel
            : texts.sentDirect}
      </span>
    </p>
  );
}
