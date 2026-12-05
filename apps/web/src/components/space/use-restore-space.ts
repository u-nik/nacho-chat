import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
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
  const mutation = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/deletion", {
    onSuccess: async () => {
      // Erst mit der neuen Liste gilt der Space wieder als nutzbar; so lange bleibt die Aktion gesperrt.
      await queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      toast.success(messages.space.deleted.restored(space.name), { testId: "toast-space-restored" });
    },
  });
  return {
    restore: () => mutation.mutate({ params: { path: { spaceId: space.id } } }),
    busy: mutation.isPending,
    error: mutation.isError ? mutation.error : null,
  };
}
