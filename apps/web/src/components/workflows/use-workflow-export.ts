import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { attachmentName, saveFile } from "@/lib/download";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";

// "Export": loads the workflow as a file and hands it to the browser for saving, under the name the server gives it.
export function useWorkflowExport(space: Space, workflow: Workflow): { start: () => void; busy: boolean } {
  const texts = useMessages().workflows.menu;
  const mutation = useMutation({
    mutationFn: async () => {
      const { data, response } = await api.GET("/api/v1/spaces/{spaceId}/workflows/{workflowId}/export", {
        params: { path: { spaceId: space.id, workflowId: workflow.id } },
        parseAs: "blob",
      });
      if (data === undefined) {
        throw clientError("unknown", "Response without body");
      }
      return { blob: data, name: attachmentName(response.headers.get("Content-Disposition"), "workflow.json") };
    },
    meta: { errorToast: texts.exportFailed },
    onSuccess: ({ blob, name }) => saveFile(blob, name),
  });
  return {
    start: () => {
      if (!mutation.isPending) {
        mutation.mutate();
      }
    },
    busy: mutation.isPending,
  };
}
