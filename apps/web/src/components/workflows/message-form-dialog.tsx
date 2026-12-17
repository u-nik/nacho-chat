import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { messageQueries } from "@/lib/queries/messages";
import { reloadMessage } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Message, Space } from "@/types";
import { FormAnswersForm } from "./form-answers-form";
import { useMessageForm } from "./use-message-form";
import { WorkflowFormDialog } from "./workflow-form-dialog";

interface MessageFormDialogProps {
  space: Space;
  // The message whose form the dialog shows, as the list has it now.
  message: Message;
  open: boolean;
  onClose: () => void;
  // The list the message stands in: once the form is sent, focus goes to the line in place of its button.
  list: () => HTMLElement | null;
}

const takesNothing = (error: unknown) =>
  hasErrorCode(error, "action_closed") || hasErrorCode(error, "conversation_archived");

// The form of a message, opened by its button (specification 3.7, 3.25): it loads when the dialog opens, and the first
// form sent decides. The dialog belongs to the list, not to the row, so that it stays open while the row scrolls away.
// If somebody else sends the form meanwhile or it expires, the dialog says so and closes; so it does when the server
// refuses to read or take it, also for a channel archived meanwhile.
export function MessageFormDialog({ space, message, open, onClose, list }: MessageFormDialogProps) {
  const messages = useMessages();
  const texts = messages.workflows.answers;
  const queryClient = useQueryClient();
  const query = useQuery({ ...messageQueries.form(space.id, message.conversationId, message.id), enabled: open });
  const sending = useMessageForm(space.id, message, onClose);
  const form = query.data ?? null;

  // While the person's own answers are on their way or went through, the message changes by their doing.
  const decidedElsewhere = message.actions?.state !== "open" && !sending.sending && !sending.sent;
  const closed = open && (decidedElsewhere || takesNothing(query.error) || takesNothing(sending.error));
  const leave = useEffectEvent(() => {
    const archived =
      hasErrorCode(query.error, "conversation_archived") || hasErrorCode(sending.error, "conversation_archived");
    toast.info(archived ? messages.errors.conversation_archived : texts.closed, { testId: "toast-form-closed" });
    // A refused send has reloaded already; a refused read means the message shows an old state too.
    if (takesNothing(query.error)) {
      reloadMessage(queryClient, space.id, message);
    }
    onClose();
  });
  useEffect(() => {
    if (closed) {
      leave();
    }
  }, [closed]);

  return (
    <WorkflowFormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      form={form}
      testId="message-form-dialog"
      fallbackFocus={() =>
        list()?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"] [data-message-buttons]`) ??
        null
      }
    >
      {form !== null ? (
        <FormAnswersForm
          space={space}
          form={form}
          submitLabel={texts.send}
          busyLabel={texts.sending}
          busy={sending.sending || sending.sent}
          error={sending.error}
          onSubmit={sending.send}
          onEdit={sending.dismiss}
        />
      ) : query.error != null && !takesNothing(query.error) ? (
        <div className="flex flex-col items-start gap-4">
          <ErrorNote error={query.error} testId="message-form-error" />
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()} data-testid="message-form-retry">
            {messages.errorView.retry}
          </Button>
        </div>
      ) : (
        <p role="status" className="text-caption text-muted" data-testid="message-form-pending">
          {texts.loading}
        </p>
      )}
    </WorkflowFormDialog>
  );
}
