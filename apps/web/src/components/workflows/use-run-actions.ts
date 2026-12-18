import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { replaceListItem } from "@/lib/lists";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { cancellationOutcome } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Schema, Space, WorkflowRun } from "@/types";

type RunList = InfiniteData<Schema<"WorkflowRunList">, string | null>;

interface RunActions {
  // Asks first: what the run has done stays, and a step under way still acts.
  cancel: (run: WorkflowRun) => void;
  busy: boolean;
}

// Cancelling a run that has not ended. Its row shows the answer at once, under every filter of the history.
export function useRunActions(space: Space, workflowId: string): RunActions {
  const texts = useMessages().workflows.runs;
  const queryClient = useQueryClient();
  const runs = workflowKeys.runs(space.id, workflowId);

  const cancellation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/workflows/{workflowId}/runs/{runId}/cancellation",
    {
      meta: { errorToast: texts.cancelFailed },
      onSuccess: (run) => {
        queryClient.setQueryData(workflowQueries.run(space.id, workflowId, run.id).queryKey, run);
        queryClient.setQueriesData<RunList>({ queryKey: runs }, (list) =>
          replaceListItem<WorkflowRun, Schema<"WorkflowRunList">, string | null>(list, run),
        );
        // Under a filter by state the row may no longer belong: the lists reload behind it.
        void queryClient.invalidateQueries({ queryKey: runs });
        // A run that ended before the request arrived comes back as it ended: what it did, it did.
        if (cancellationOutcome(run) === "cancelled") {
          toast.success(texts.cancelled, { testId: "toast-workflow-run-cancelled" });
        } else {
          toast.info(texts.alreadyEnded, { testId: "toast-workflow-run-ended" });
        }
      },
      onError: () => void queryClient.invalidateQueries({ queryKey: runs }),
    },
  );

  return {
    cancel: async (run) => {
      const confirm = texts.cancelConfirm;
      const confirmed = await alert({
        title: confirm.title,
        description: confirm.text,
        confirm: confirm.confirm,
        cancel: confirm.cancel,
        tone: "danger",
      });
      if (confirmed) {
        cancellation.mutate({ params: { path: { spaceId: space.id, workflowId, runId: run.id } } });
      }
    },
    busy: cancellation.isPending,
  };
}
