import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useJoinChannel } from "./use-join-channel";

interface JoinChannelProps {
  space: Space;
  conversation: Conversation;
}

// A public channel the person does not belong to: name and description are visible, the history only after joining.
export function JoinChannel({ space, conversation }: JoinChannelProps) {
  const messages = useMessages();
  const texts = messages.conversation;
  const { join, busy } = useJoinChannel(space, conversation);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-6" data-testid="join-channel">
      <div className="m-auto flex w-full max-w-md flex-col items-center gap-4 text-center">
        <h2 className="text-heading">{texts.join.title({ name: conversation.name })}</h2>
        {conversation.description !== "" && (
          <p className="whitespace-pre-wrap wrap-anywhere" data-testid="join-channel-description">
            {conversation.description}
          </p>
        )}
        {conversation.archivedAt === null ? (
          <>
            <p className="text-muted">{texts.join.text}</p>
            <Button onClick={join} disabled={busy} data-testid="join-channel-submit">
              {busy ? texts.join.submitting : texts.join.submit}
            </Button>
          </>
        ) : (
          <Notice title={texts.archivedNotice.title} testId="archived-notice">
            {texts.archivedNotice.text}
          </Notice>
        )}
      </div>
    </div>
  );
}
