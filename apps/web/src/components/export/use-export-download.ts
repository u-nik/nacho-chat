import { useMutation } from "@tanstack/react-query";
import { api, streamedRequest } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { attachmentName, saveFile } from "@/lib/download";

// Was exportiert wird: die Auskunft über den eigenen Account oder ein Space.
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
    throw clientError("unknown", "Antwort ohne Körper");
  }
  return { blob: data, name: attachmentName(response.headers.get("Content-Disposition"), "nacho-export.json") };
}

interface ExportDownload {
  start: () => void;
  busy: boolean;
  error: unknown;
}

// Lädt den Export und gibt ihn dem Browser zum Speichern. Ein Fehler, bevor die Datei kommt, zeigt seine Referenz; bricht sie unterwegs ab, speichert der Browser nichts.
export function useExportDownload(target: ExportTarget): ExportDownload {
  const mutation = useMutation({
    mutationFn: () => loadExport(target),
    onSuccess: ({ blob, name }) => saveFile(blob, name),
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
