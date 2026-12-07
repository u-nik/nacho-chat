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

// What a slash command answers only to the person themselves (such as `/help`). It appears above the composer and
// nowhere else: nobody else sees it, and after a reload it is gone.
export function CommandReply({ space, reply, onDismiss }: CommandReplyProps) {
  const texts = useMessages().composer.command;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-control border border-border bg-surface-raised p-3"
      data-testid="command-reply"
    >
      {/* A long reply scrolls; with the keyboard this works only if the area can take focus. The lint rule against
          `tabIndex` on non-interactive elements is turned off for this file (biome.json). */}
      <section
        aria-label={texts.onlyYou}
        tabIndex={0}
        className="flex max-h-60 min-w-0 flex-1 flex-col gap-1 overflow-y-auto"
        data-testid="command-reply-body"
      >
        <p className="text-caption text-muted">{texts.onlyYou}</p>
        <MessageBody body={reply.body} space={space} mentions={reply.mentions} />
      </section>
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
