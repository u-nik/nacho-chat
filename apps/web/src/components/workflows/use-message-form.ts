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
  // The person changed an answer: the last error no longer holds.
  dismiss: () => void;
}

// Sending the answers to the form of a message (specification 3.25). The first form sent decides: the message from the
// answer goes into the cache at once, and the event for it then changes nothing more. After an error the message has
// often changed meanwhile (somebody sent the form first, it expired): whatever shows it reloads.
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
    dismiss: () => {
      if (mutation.isError) {
        mutation.reset();
      }
    },
  };
}
