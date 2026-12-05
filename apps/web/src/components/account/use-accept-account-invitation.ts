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
  // Solange eine Einladung angenommen wird, sind alle gesperrt.
  busy: boolean;
  // Die Einladung, die gerade angenommen wird oder zuletzt scheiterte.
  invitationId: string | null;
  error: unknown;
}

// Nimmt eine Einladung an die eigene Adresse an und führt danach in den Space.
export function useAcceptAccountInvitation(onAccepted?: () => void): AcceptAccountInvitation {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = $api.useMutation("put", "/api/v1/account/invitations/{invitationId}/acceptance", {
    onSuccess: async ({ space }, variables) => {
      const spacesKey = spaceQueries.list().queryKey;
      const invitationsKey = accountQueries.invitations().queryKey;
      // Der neue Space muss in der Liste stehen, bevor seine Route ihn sucht: Die Antwort trägt ihn. Die Einladung ist erledigt.
      queryClient.setQueryData(spacesKey, (list) => withSpace(list, space));
      queryClient.setQueryData(invitationsKey, (list) => removeListItem(list, variables.params.path.invitationId));
      void queryClient.invalidateQueries({ queryKey: spacesKey });
      void queryClient.invalidateQueries({ queryKey: invitationsKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug } });
      toast.success(messages.invitation.joined(space.name), { testId: "toast-joined" });
      onAccepted?.();
    },
    onError: () => {
      // Abgelaufen oder zurückgezogen: Die Liste zeigt danach, was noch offen ist.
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
