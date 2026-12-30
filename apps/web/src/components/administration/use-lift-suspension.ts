import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { administrationQueries, adoptPlatformSpace } from "@/lib/queries/administration";
import { useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";

interface LiftSuspension {
  lift: () => Promise<void>;
  busy: boolean;
}

// Opens a suspended Space to its members again, after a confirmation. The button disappears with the suspension:
// `fallbackFocus` names where focus goes.
export function useLiftSuspension(space: PlatformSpace, fallbackFocus: () => HTMLElement | null): LiftSuspension {
  const texts = useMessages().administration.suspension;
  const queryClient = useQueryClient();
  const mutation = $api.useMutation("delete", "/api/v1/admin/spaces/{spaceId}/suspension", {
    meta: { errorToast: texts.liftFailed },
    onSuccess: (detail) => {
      adoptPlatformSpace(queryClient, detail);
      toast.success(texts.lifted({ name: detail.space.name }), { testId: "toast-suspension-lifted" });
    },
    onError: (error) => {
      // Somebody else has lifted it, or the Space is gone: the page shows what holds now.
      if (hasErrorCode(error, "not_found")) {
        void queryClient.invalidateQueries({ queryKey: administrationQueries.space(space.id).queryKey });
      }
    },
  });
  const { title, text, textDeleted, confirm } = texts.liftDialog;
  return {
    lift: async () => {
      const confirmed = await alert({
        title: title({ name: space.name }),
        description: space.deletion === null ? text : textDeleted,
        confirm,
        fallbackFocus,
      });
      if (confirmed) {
        mutation.mutate({ params: { path: { spaceId: space.id } } });
      }
    },
    busy: mutation.isPending,
  };
}
