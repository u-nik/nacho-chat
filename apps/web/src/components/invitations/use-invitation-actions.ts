import { useMutationState, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { removeListItem, replaceListItem } from "@/lib/lists";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Invitation, Space } from "@/types";

const REVOCATION_PATH = "/api/v1/spaces/{spaceId}/invitations/{invitationId}";

interface RevocationTarget {
  params: { path: { spaceId: string; invitationId: string } };
}

// Die Einladungen, die dieser Tab zurückgezogen oder dabei schon nicht mehr vorgefunden hat, solange TanStack Query die Aufrufe noch kennt.
export function useRevokedInvitationIds(): string[] {
  return useMutationState({
    filters: {
      mutationKey: ["delete", REVOCATION_PATH],
      predicate: ({ state }) => state.status === "success" || hasErrorCode(state.error, "not_found"),
    },
    select: (mutation) => (mutation.state.variables as RevocationTarget).params.path.invitationId,
  });
}

interface InvitationActions {
  resend: (invitation: Invitation) => void;
  revoke: (invitation: Invitation) => void;
  // Solange eine Aktion läuft, sind alle Zeilen gesperrt.
  busy: boolean;
}

export function useInvitationActions(space: Space): InvitationActions {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const texts = messages.invitations.list;
  const target = (invitation: Invitation): RevocationTarget => ({
    params: { path: { spaceId: space.id, invitationId: invitation.id } },
  });
  const listKey = invitationQueries.list(space.id).queryKey;
  const reload = () => void queryClient.invalidateQueries({ queryKey: listKey });
  // Nach einem Fehler gilt der Stand des Servers: was aus der Einladung wurde und ob das Recht dazu noch besteht.
  const reloadAfterError = () => {
    reload();
    void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
  };

  const delivery = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations/{invitationId}/deliveries", {
    meta: {
      errorToast: texts.resendFailed,
      // Erneutes Senden zählt wie eine neue Einladung gegen die Grenze des Space.
      errorTexts: { limit_reached: messages.invitations.limitReached(LIMITS.invitationsPerSpaceAndDay) },
    },
    onSuccess: (invitation) => {
      // Die erneuerte Einladung trägt eine neue Frist; die Antwort ist der neue Stand der Zeile.
      queryClient.setQueryData(listKey, (list) => replaceListItem(list, invitation));
      reload();
      toast.success(texts.resent, { testId: "toast-invitation-resent" });
    },
    onError: reloadAfterError,
  });

  const revocation = $api.useMutation("delete", REVOCATION_PATH, {
    meta: { errorToast: texts.revokeFailed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(listKey, (list) => removeListItem(list, variables.params.path.invitationId));
      reload();
      toast.success(texts.revoked, { testId: "toast-invitation-revoked" });
    },
    onError: reloadAfterError,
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
