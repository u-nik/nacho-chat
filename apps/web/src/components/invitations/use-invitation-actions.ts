import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { invitationQueries } from "@/lib/queries/invitations";
import { useMessages } from "@/messages";
import type { Invitation, Space } from "@/types";

interface InvitationActions {
  resend: (invitation: Invitation) => void;
  revoke: (invitation: Invitation) => void;
  // Solange eine Aktion läuft und die Liste neu lädt, sind alle Zeilen gesperrt.
  busy: boolean;
}

export function useInvitationActions(space: Space): InvitationActions {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const texts = messages.invitations.list;
  const target = (invitation: Invitation) => ({
    params: { path: { spaceId: space.id, invitationId: invitation.id } },
  });
  const reload = () => queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });

  const delivery = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations/{invitationId}/deliveries", {
    meta: { errorToast: texts.resendFailed },
    onSuccess: async () => {
      // Die erneuerte Einladung trägt eine neue Frist.
      await reload();
      toast.success(texts.resent, { testId: "toast-invitation-resent" });
    },
    // Auch nach einem Fehler: Eine inzwischen angenommene oder zurückgezogene Einladung verschwindet so aus der Liste.
    onError: () => void reload(),
  });

  const revocation = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/invitations/{invitationId}", {
    meta: { errorToast: texts.revokeFailed },
    onSuccess: async () => {
      await reload();
      toast.success(texts.revoked, { testId: "toast-invitation-revoked" });
    },
    onError: () => void reload(),
  });

  const busy = delivery.isPending || revocation.isPending;

  return {
    resend: (invitation) => {
      if (!busy) {
        delivery.mutate(target(invitation));
      }
    },
    revoke: async (invitation) => {
      const confirmed = await alert({
        title: texts.confirmRevoke.title,
        description: texts.confirmRevoke.text,
        confirm: texts.confirmRevoke.confirm,
        tone: "danger",
      });
      if (confirmed) {
        revocation.mutate(target(invitation));
      }
    },
    busy,
  };
}
