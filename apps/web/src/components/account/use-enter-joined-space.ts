import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Leads into a Space the person has just joined from the list of what they are offered: it may have been there twice, as
// an invitation and through the domain of their address.
export function useEnterJoinedSpace(onEntered?: () => void): (space: Space) => Promise<void> {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async (space) => {
    const spacesKey = spaceQueries.list().queryKey;
    // The new Space must be in the list before its route looks for it: the response carries it.
    queryClient.setQueryData(spacesKey, (list) => withSpace(list, space));
    void queryClient.invalidateQueries({ queryKey: spacesKey });
    void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey });
    void queryClient.invalidateQueries({ queryKey: accountQueries.joinableSpaces().queryKey });
    await navigate({ to: "/s/$slug", params: { slug: space.slug } });
    toast.success(messages.invitation.joined({ space: space.name }), { testId: "toast-joined" });
    onEntered?.();
  };
}
