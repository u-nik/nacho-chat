import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";

interface AcceptInvitation {
  accept: () => void;
  // Gesperrt bleibt die Aktion, bis die Ansicht des Space erscheint.
  busy: boolean;
  idle: boolean;
  error: unknown;
}

// Nimmt die Einladung hinter einem Link an und führt in den Space; wer schon Mitglied ist, landet ebenfalls dort.
export function useAcceptInvitation(token: string): AcceptInvitation {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = $api.useMutation("put", "/api/v1/invitations/{token}/acceptance", {
    onSuccess: async ({ space }) => {
      const spacesKey = spaceQueries.list().queryKey;
      // Der Space muss in der Liste stehen, bevor seine Route ihn sucht: Die Antwort trägt ihn, nachgeladen wird im Hintergrund.
      queryClient.setQueryData(spacesKey, (list) => withSpace(list, space));
      void queryClient.invalidateQueries({ queryKey: spacesKey });
      // Eine Einladung an die eigene Adresse ist damit erledigt.
      void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug }, replace: true });
      toast.success(messages.invitation.joined(space.name), { testId: "toast-joined" });
    },
  });
  return {
    accept: () => mutation.mutate({ params: { path: { token } } }),
    busy: mutation.isPending || mutation.isSuccess,
    idle: mutation.isIdle,
    error: mutation.isError ? mutation.error : null,
  };
}
