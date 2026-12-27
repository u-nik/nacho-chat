import { useQueryClient } from "@tanstack/react-query";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { dropImportUpload } from "@/lib/import-upload";
import { putImport, reloadImports } from "@/lib/queries/imports";
import { useMessages } from "@/messages";
import type { SpaceImport } from "@/types";

interface CancelImport {
  cancel: (entry: SpaceImport) => void;
  busy: boolean;
}

// Cancelling an import that has not ended (3.34), after a confirmation: what it wrote and its archive are gone.
export function useCancelImport(spaceId: string): CancelImport {
  const texts = useMessages().imports.cancel;
  const queryClient = useQueryClient();
  const cancellation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/imports/{importId}/cancellation", {
    meta: { errorToast: texts.failed },
    onSuccess: (entry) => {
      dropImportUpload(spaceId);
      return putImport(queryClient, spaceId, entry);
    },
    onError: () => reloadImports(queryClient, spaceId),
  });
  return {
    cancel: async (entry) => {
      const confirmed = await alert({
        title: texts.title,
        description: entry.status === "importing" ? texts.importing : texts.waiting,
        confirm: texts.confirm,
        cancel: texts.keep,
        tone: "danger",
      });
      if (confirmed) {
        cancellation.mutate({ params: { path: { spaceId, importId: entry.id } } });
      }
    },
    busy: cancellation.isPending,
  };
}
