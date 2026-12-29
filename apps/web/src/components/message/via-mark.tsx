import { useMessages } from "@/messages";

// The mark next to the name of a message that a connected application sent or edited for its author (specification
// 3.30): everybody reads that a model may have worded it. A pod of the previous release sends no `via`; then there is
// none.
export function ViaMark({ via }: { via: string | null | undefined }) {
  const messages = useMessages();
  if (via == null) {
    return null;
  }
  return (
    <span
      className="min-w-0 truncate text-caption font-normal text-muted"
      title={messages.message.viaHint({ application: via })}
      data-testid="message-via"
    >
      {messages.message.via({ application: via })}
    </span>
  );
}
