import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpaceChange } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface SetAway {
  setAway: (away: boolean) => void;
  pending: boolean;
}

// Von Hand abwesend oder wieder da: Die Angabe gehört zur eigenen Mitgliedschaft in diesem Space. Andere sehen sie am Status.
export function useSetAway(space: Space): SetAway {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const spacesKey = spaceQueries.list().queryKey;
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    meta: { errorToast: messages.presence.own.failed },
    // Die Antwort ist das Mitglied, wie andere es sehen; die Angabe selbst steht an der eigenen Mitgliedschaft.
    onSuccess: (_member, variables) => {
      const { away } = variables.body;
      if (away !== undefined) {
        queryClient.setQueryData(spacesKey, (list) =>
          withSpaceChange(list, variables.params.path.spaceId, (entry) => ({
            ...entry,
            membership: { ...entry.membership, away },
          })),
        );
      }
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: spacesKey, exact: true }),
  });
  return {
    setAway: (away) =>
      mutate({ params: { path: { spaceId: space.id, memberId: space.membership.memberId } }, body: { away } }),
    pending: isPending,
  };
}
