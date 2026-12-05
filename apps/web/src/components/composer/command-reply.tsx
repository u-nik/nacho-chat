import { X } from "lucide-react";
import { MessageBody } from "@/components/message/message-body";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { CommandReply as CommandReplyData, Space } from "@/types";

interface CommandReplyProps {
  space: Space;
  reply: CommandReplyData;
  onDismiss: () => void;
}

// Was ein Slash-Command nur der Person selbst antwortet (etwa `/help`). Es steht über dem Eingabefeld und nirgends sonst: Niemand anders sieht es, und nach dem Neuladen ist es weg.
export function CommandReply({ space, reply, onDismiss }: CommandReplyProps) {
  const texts = useMessages().composer.command;
  return (
    <div
      role="status"
      className="flex max-h-60 items-start gap-2 overflow-y-auto rounded-control border border-border bg-surface-raised p-3"
      data-testid="command-reply"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-caption text-muted">{texts.onlyYou}</p>
        <MessageBody body={reply.body} space={space} mentions={reply.mentions} />
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={texts.dismiss}
        title={texts.dismiss}
        className="shrink-0 text-muted hover:text-foreground"
        onClick={onDismiss}
        data-testid="command-reply-dismiss"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
