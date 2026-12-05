import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpaceChange } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface RestoreSpace {
  restore: () => void;
  busy: boolean;
  error: unknown;
}

export function useRestoreSpace(space: Space): RestoreSpace {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const listKey = spaceQueries.list().queryKey;
  const mutation = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/deletion", {
    onSuccess: () => {
      // Wiederherstellen ändert den Stand des Space; mit dem alten ETag aus dem Cache scheiterte das nächste Speichern (412).
      queryClient.removeQueries({ queryKey: spaceQueries.detail(space.id).queryKey });
      queryClient.removeQueries({ queryKey: invitationQueries.list(space.id).queryKey });
      // Ohne Löschung in der Liste gilt der Space sofort wieder als nutzbar; nachgeladen wird im Hintergrund.
      queryClient.setQueryData(listKey, (list) =>
        withSpaceChange(list, space.id, (entry) => ({ ...entry, deletion: null })),
      );
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.space.deleted.restored(space.name), { testId: "toast-space-restored" });
    },
    // Meist hat jemand anderes den Space inzwischen wiederhergestellt, oder die Frist ist um: Die Liste zeigt, was gilt.
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey }),
  });
  return {
    restore: () => mutation.mutate({ params: { path: { spaceId: space.id } } }),
    busy: mutation.isPending,
    error: mutation.isError ? mutation.error : null,
  };
}
