import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { applyMessage, reloadMessage } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { FormAnswers, Message } from "@/types";

const SUBMISSIONS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/submissions";

interface MessageForm {
  send: (answers: FormAnswers) => void;
  // The answers are on their way.
  sending: boolean;
  // The answers went through: the dialog sends nothing more.
  sent: boolean;
  // What sending failed on; field errors stand at their fields.
  error: unknown;
}

// After an error the message has often changed meanwhile (sent by somebody else, expired): whatever shows it reloads.
export function useMessageForm(spaceId: string, message: Message, onSent: () => void): MessageForm {
  const texts = useMessages().workflows.answers;
  const queryClient = useQueryClient();
  const mutation = $api.useMutation("post", SUBMISSIONS_PATH, {
    onSuccess: (sent) => {
      applyMessage(queryClient, spaceId, sent, false);
      toast.success(texts.sent, { testId: "toast-form-sent" });
      onSent();
    },
    onError: () => reloadMessage(queryClient, spaceId, message),
  });
  return {
    send: (answers) =>
      mutation.mutate({
        params: { path: { spaceId, conversationId: message.conversationId, messageId: message.id } },
        body: { answers },
      }),
    sending: mutation.isPending,
    sent: mutation.isSuccess,
    error: mutation.error,
  };
}
