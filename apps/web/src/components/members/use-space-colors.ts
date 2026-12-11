import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpaceChange } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space, ThemeColors } from "@/types";

// The response of the member route is the member as others see it; the colors are on the person's own membership in
// the list of Spaces, from which the shell takes them (useAppearance).
export function keepOwnColors(queryClient: QueryClient, spaceId: string, colors: ThemeColors | null): void {
  queryClient.setQueryData(spaceQueries.list().queryKey, (list) =>
    withSpaceChange(list, spaceId, (entry) => ({ ...entry, membership: { ...entry.membership, colors } })),
  );
}

interface SpaceColorsChoice {
  colors: ThemeColors | null;
  choose: (colors: ThemeColors | null) => void;
  pending: boolean;
}

// The colors of one's own in this Space, chosen by a tile: it applies and saves at once, like the skin tone. Null
// takes them away, and the Space looks like Nacho in the account's scheme.
export function useSpaceColors(space: Space): SpaceColorsChoice {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    meta: { errorToast: messages.members.profile.colors.failed },
    onSuccess: (_member, variables) =>
      keepOwnColors(queryClient, variables.params.path.spaceId, variables.body.colors ?? null),
    onError: () => void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true }),
  });
  return {
    colors: space.membership.colors ?? null,
    choose: (colors) => {
      if (!isPending) {
        mutate({ params: { path: { spaceId: space.id, memberId: space.membership.memberId } }, body: { colors } });
      }
    },
    pending: isPending,
  };
}
