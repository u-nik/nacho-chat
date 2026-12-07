import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { removeListItem } from "@/lib/lists";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { AccountInvitation } from "@/types";

interface AcceptAccountInvitation {
  accept: (invitation: AccountInvitation) => void;
  // While an invitation is being accepted, all of them are disabled.
  busy: boolean;
  // The invitation that is being accepted right now or that failed last.
  invitationId: string | null;
  error: unknown;
}

// Accepts an invitation to the person's own address and then leads into the Space.
export function useAcceptAccountInvitation(onAccepted?: () => void): AcceptAccountInvitation {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = $api.useMutation("put", "/api/v1/account/invitations/{invitationId}/acceptance", {
    onSuccess: async ({ space }, variables) => {
      const spacesKey = spaceQueries.list().queryKey;
      const invitationsKey = accountQueries.invitations().queryKey;
      // The new Space must be in the list before its route looks for it: the response carries it. The invitation is
      // done.
      queryClient.setQueryData(spacesKey, (list) => withSpace(list, space));
      queryClient.setQueryData(invitationsKey, (list) => removeListItem(list, variables.params.path.invitationId));
      void queryClient.invalidateQueries({ queryKey: spacesKey });
      void queryClient.invalidateQueries({ queryKey: invitationsKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug } });
      toast.success(messages.invitation.joined(space.name), { testId: "toast-joined" });
      onAccepted?.();
    },
    onError: () => {
      // Expired or withdrawn: the list then shows what is still open.
      void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey });
    },
  });
  return {
    accept: (invitation) => mutation.mutate({ params: { path: { invitationId: invitation.id } } }),
    busy: mutation.isPending,
    invitationId: mutation.variables?.params.path.invitationId ?? null,
    error: mutation.isError ? mutation.error : null,
  };
}
