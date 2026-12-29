import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { workflowQueries } from "@/lib/queries/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, FormAnswers, Space } from "@/types";

export interface StartWorkflow {
  // A workflow that begins with a form starts with its answers; onStarted follows the start that went through.
  start: (workflow: ChannelWorkflow, answers?: FormAnswers, onStarted?: () => void) => void;
  running: boolean;
  // The last start went through: a dialog that started it sends nothing more until it closes.
  succeeded: boolean;
  // What the last start failed on; the composer shows it like a command's error.
  error: unknown;
  dismiss: () => void;
}

// Starts a workflow by hand in a channel (3.25), one that begins with a form with its answers. The same workflow with the
// same answers again after a failure carries the client ID of the first attempt: if that one arrived and only the answer
// did not, the server starts no second run. Other answers are another start.
export function useStartWorkflow(space: Space, conversationId: string): StartWorkflow {
  const texts = useMessages().workflows.start;
  const queryClient = useQueryClient();
  const attempt = useRef<CommandAttempt | null>(null);
  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/workflow-runs", {
    onSuccess: (_, variables) => {
      if (attempt.current?.clientId === variables.body.clientId) {
        attempt.current = null;
      }
    },
    // What the start refused for (a draft, the bot gone from the channel) is what the menu should no longer offer.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: workflowQueries.inChannel(space.id, conversationId).queryKey }),
  });
  return {
    start: (workflow, answers, onStarted) => {
      const command = JSON.stringify([workflow.id, answers ?? null]);
      attempt.current = nextAttempt(attempt.current, command, () => crypto.randomUUID());
      mutation.mutate(
        {
          params: { path: { spaceId: space.id, conversationId } },
          body: {
            workflowId: workflow.id,
            clientId: attempt.current.clientId,
            ...(answers === undefined ? {} : { answers }),
          },
        },
        {
          onSuccess: () => {
            toast.success(texts.started({ name: workflow.name }), { testId: "toast-workflow-started" });
            onStarted?.();
          },
        },
      );
    },
    running: mutation.isPending,
    succeeded: mutation.isSuccess,
    error: mutation.error,
    dismiss: mutation.reset,
  };
}
