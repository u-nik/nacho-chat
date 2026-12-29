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
      // Restoring changes the Space's state; with the old ETag from the cache, the next save would fail (412).
      queryClient.removeQueries({ queryKey: spaceQueries.detail(space.id).queryKey });
      queryClient.removeQueries({ queryKey: invitationQueries.list(space.id).queryKey });
      // Without a deletion in the list, the Space counts as usable again at once; the list reloads in the background.
      queryClient.setQueryData(listKey, (list) =>
        withSpaceChange(list, space.id, (entry) => ({ ...entry, deletion: null })),
      );
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.space.deleted.restored({ name: space.name }), { testId: "toast-space-restored" });
    },
    // Usually someone else has restored the Space in the meantime, or the grace period is over: the list shows what
    // applies.
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey }),
  });
  return {
    restore: () => mutation.mutate({ params: { path: { spaceId: space.id } } }),
    busy: mutation.isPending,
    error: mutation.isError ? mutation.error : null,
  };
}
