import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, streamedRequest } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import { attachmentName, saveFile } from "@/lib/download";
import { spaceQueries } from "@/lib/queries/spaces";

// What is exported: the information about the person's own account or a Space.
export type ExportTarget = { kind: "account" } | { kind: "space"; spaceId: string };

interface ExportFile {
  blob: Blob;
  name: string;
}

async function loadExport(target: ExportTarget): Promise<ExportFile> {
  const { data, response } =
    target.kind === "account"
      ? await api.GET("/api/v1/account/export", { parseAs: "blob", fetch: streamedRequest })
      : await api.GET("/api/v1/spaces/{spaceId}/export", {
          params: { path: { spaceId: target.spaceId } },
          parseAs: "blob",
          fetch: streamedRequest,
        });
  if (data === undefined) {
    throw clientError("unknown", "Response without body");
  }
  return { blob: data, name: attachmentName(response.headers.get("Content-Disposition"), "nacho-export.json") };
}

interface ExportDownload {
  start: () => void;
  busy: boolean;
  error: unknown;
}

// Loads the export and hands it to the browser for saving. An error before the file arrives shows its reference; if the
// file breaks off on the way, the browser saves nothing.
export function useExportDownload(target: ExportTarget): ExportDownload {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => loadExport(target),
    onSuccess: ({ blob, name }) => saveFile(blob, name),
    // The page still showed the Space as one that can be exported: the list knows better.
    onError: (error) => {
      if (hasErrorCode(error, "space_purge_started")) {
        void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      }
    },
  });
  return {
    start: () => {
      if (!mutation.isPending) {
        mutation.mutate();
      }
    },
    busy: mutation.isPending,
    error: mutation.isError ? mutation.error : null,
  };
}
