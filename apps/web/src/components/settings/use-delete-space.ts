import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { reportMutationError } from "@/lib/queries/client";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpaceChange } from "@/lib/spaces";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface DeleteSpace {
  confirmation: string;
  setConfirmation: (confirmation: string) => void;
  // Only the typed address of the Space enables deletion.
  confirmed: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
}

export function useDeleteSpace(space: Space): DeleteSpace {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState("");

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/deletion", {
    // 201: this call deleted it. 200: the Space was already deleted. Both are the desired state.
    onSuccess: (deletion) => {
      const listKey = spaceQueries.list().queryKey;
      // The response carries the deadline: with it in the list, the route shows the deleted Space instead of the
      // settings.
      queryClient.setQueryData(listKey, (list) => withSpaceChange(list, space.id, (entry) => ({ ...entry, deletion })));
      void queryClient.invalidateQueries({ queryKey: listKey });
      // Deleting changes the Space's state and ends its invitations; nothing is reloaded, since the server does not
      // deliver a deleted Space.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.detail(space.id).queryKey, refetchType: "none" });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey, refetchType: "none" });
      toast.success(messages.settings.danger.deleted({ name: space.name }), { testId: "toast-space-deleted" });
    },
    onError: (error) => {
      // Usually someone else has changed the person's own role in the meantime: the list shows what the interface may
      // still offer.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // Without the permission the danger zone disappears without comment, and without the membership "Space not found"
      // would look like success: the toast says what happened.
      if (hasErrorCode(error, "forbidden") || hasErrorCode(error, "not_found")) {
        reportMutationError(messages.settings.danger.deleteFailed, error);
      }
    },
  });

  const confirmed = trimSpace(confirmation) === space.slug;
  const busy = mutation.isPending || mutation.isSuccess;
  // The confirmation is not input that could be lost: closing does not ask first.
  useFormDialogGuard({ dirty: false, busy });

  return {
    confirmation,
    setConfirmation,
    confirmed,
    submit: (event) => {
      event.preventDefault();
      if (busy || !confirmed) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: { slug: space.slug } });
    },
    busy,
    error: mutation.isError ? mutation.error : null,
  };
}
