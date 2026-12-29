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
  // The action stays disabled until the Space's view appears.
  busy: boolean;
  idle: boolean;
  error: unknown;
}

// Accepts the invitation behind a link and leads into the Space; whoever is already a member also ends up there.
export function useAcceptInvitation(token: string): AcceptInvitation {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = $api.useMutation("put", "/api/v1/invitations/{token}/acceptance", {
    onSuccess: async ({ space }) => {
      const spacesKey = spaceQueries.list().queryKey;
      // The Space must be in the list before its route looks for it: the response carries it, and the list reloads in
      // the background.
      queryClient.setQueryData(spacesKey, (list) => withSpace(list, space));
      void queryClient.invalidateQueries({ queryKey: spacesKey });
      // An invitation to the person's own address is thereby done.
      void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey });
      void queryClient.invalidateQueries({ queryKey: accountQueries.joinableSpaces().queryKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug }, replace: true });
      toast.success(messages.invitation.joined({ space: space.name }), { testId: "toast-joined" });
    },
  });
  return {
    accept: () => mutation.mutate({ params: { path: { token } } }),
    busy: mutation.isPending || mutation.isSuccess,
    idle: mutation.isIdle,
    error: mutation.isError ? mutation.error : null,
  };
}
