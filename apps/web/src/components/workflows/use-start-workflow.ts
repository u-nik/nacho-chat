import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { workflowQueries } from "@/lib/queries/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Space } from "@/types";

interface StartWorkflow {
  start: (workflow: ChannelWorkflow) => void;
  running: boolean;
  // What the last start failed on; the composer shows it like a command's error.
  error: unknown;
  dismiss: () => void;
}

// Starts a workflow by hand in a channel (3.25). The same workflow again after a failure carries the client ID of the
// first attempt: if that one arrived and only the answer did not, the server starts no second run.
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
    start: (workflow) => {
      attempt.current = nextAttempt(attempt.current, workflow.id, () => crypto.randomUUID());
      mutation.mutate(
        {
          params: { path: { spaceId: space.id, conversationId } },
          body: { workflowId: workflow.id, clientId: attempt.current.clientId },
        },
        { onSuccess: () => toast.success(texts.started(workflow.name), { testId: "toast-workflow-started" }) },
      );
    },
    running: mutation.isPending,
    error: mutation.error,
    dismiss: mutation.reset,
  };
}
