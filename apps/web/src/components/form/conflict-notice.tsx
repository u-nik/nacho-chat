import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface ConflictNoticeProps {
  onDiscard: () => void;
  onKeep: () => void;
}

// Shown at the save button of a form whose record someone else has saved in the meantime.
export function ConflictNotice({ onDiscard, onKeep }: ConflictNoticeProps) {
  const messages = useMessages();
  return (
    <Notice
      tone="warning"
      role="alert"
      title={messages.conflict.title}
      testId="conflict-notice"
      actions={
        <>
          <Button variant="secondary" size="sm" onClick={onDiscard} data-testid="conflict-discard">
            {messages.conflict.discard}
          </Button>
          <Button variant="secondary" size="sm" onClick={onKeep} data-testid="conflict-keep">
            {messages.conflict.keep}
          </Button>
        </>
      }
    >
      {messages.conflict.text}
    </Notice>
  );
}
