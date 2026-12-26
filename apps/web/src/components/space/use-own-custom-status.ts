import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { $api } from "@/lib/api/client";
import { accountQueries } from "@/lib/queries/account";
import { memberQueries } from "@/lib/queries/members";
import { applyMember } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { CustomStatus, Member, Space } from "@/types";

export interface OwnCustomStatus {
  // The status the person has in the Space, also one whose end has come meanwhile; null without one.
  status: CustomStatus | null;
  // Whether it keeps the notifications of the account paused.
  pausing: boolean;
  clear: () => void;
  clearing: boolean;
}

// Shows the person's member as the answer to a change of the status has it. `paused`: the change concerns a pause of the
// notifications, which is part of the account.
export function adoptOwnStatus(queryClient: QueryClient, spaceId: string, member: Member, paused: boolean): void {
  applyMember(queryClient, spaceId, member);
  if (paused) {
    void queryClient.invalidateQueries({ queryKey: accountQueries.current().queryKey });
  }
}

// The status the person gave themselves in the Space (docs/specification.md 3.13), and the way to take it back.
export function useOwnCustomStatus(space: Space): OwnCustomStatus {
  const texts = useMessages().customStatus;
  const queryClient = useQueryClient();
  const { memberId } = space.membership;
  const pausing = useSignedInAccount().pausedByStatusOf?.includes(memberId) ?? false;
  // The list of Spaces does not carry it. Until it is there, and if it cannot be loaded, the person's presence stands
  // alone.
  const own = useQuery(memberQueries.one(space.id, memberId));
  const { mutate, isPending } = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/members/me/status", {
    meta: { errorToast: texts.clearFailed },
    onSuccess: (member, { params }) => adoptOwnStatus(queryClient, params.path.spaceId, member, pausing),
    // The change may have been saved although its response got lost.
    onError: () => void queryClient.invalidateQueries({ queryKey: memberQueries.one(space.id, memberId).queryKey }),
  });
  return {
    status: own.data?.customStatus ?? null,
    pausing,
    clear: () => {
      if (!isPending) {
        mutate({ params: { path: { spaceId: space.id } } });
      }
    },
    clearing: isPending,
  };
}
