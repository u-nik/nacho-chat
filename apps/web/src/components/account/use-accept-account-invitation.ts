import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { removeListItem } from "@/lib/lists";
import { accountQueries } from "@/lib/queries/account";
import type { AccountInvitation } from "@/types";
import { useEnterJoinedSpace } from "./use-enter-joined-space";

interface AcceptAccountInvitation {
  accept: (invitation: AccountInvitation) => void;
  // While an invitation is being accepted, all of them are disabled.
  busy: boolean;
  // The invitation that is being accepted right now or that failed last.
  invitationId: string | null;
  error: unknown;
  // Forgets the error of the last attempt.
  reset: () => void;
}

// Accepts an invitation to the person's own address and then leads into the Space.
export function useAcceptAccountInvitation(onAccepted?: () => void): AcceptAccountInvitation {
  const queryClient = useQueryClient();
  const enter = useEnterJoinedSpace(onAccepted);
  const invitationsKey = accountQueries.invitations().queryKey;
  const mutation = $api.useMutation("put", "/api/v1/account/invitations/{invitationId}/acceptance", {
    onSuccess: async ({ space }, variables) => {
      // The invitation is done.
      queryClient.setQueryData(invitationsKey, (list) => removeListItem(list, variables.params.path.invitationId));
      await enter(space);
    },
    // Expired or withdrawn: the list then shows what is still open.
    onError: () => void queryClient.invalidateQueries({ queryKey: invitationsKey }),
  });
  return {
    accept: (invitation) => mutation.mutate({ params: { path: { invitationId: invitation.id } } }),
    busy: mutation.isPending,
    invitationId: mutation.variables?.params.path.invitationId ?? null,
    error: mutation.isError ? mutation.error : null,
    reset: mutation.reset,
  };
}
