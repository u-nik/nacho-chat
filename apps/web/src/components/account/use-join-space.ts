import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { removeListItem } from "@/lib/lists";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import type { JoinableSpace } from "@/types";
import { useEnterJoinedSpace } from "./use-enter-joined-space";

interface JoinSpace {
  join: (offer: JoinableSpace) => void;
  busy: boolean;
  // The Space that is being joined right now or that failed last.
  spaceId: string | null;
  error: unknown;
  // Forgets the error of the last attempt.
  reset: () => void;
}

// Joins a Space that the domain of the person's address opens to them (3.34) and then leads into it.
export function useJoinSpace(onJoined?: () => void): JoinSpace {
  const queryClient = useQueryClient();
  const enter = useEnterJoinedSpace(onJoined);
  const offersKey = accountQueries.joinableSpaces().queryKey;
  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/join", {
    onSuccess: async ({ space }) => {
      queryClient.setQueryData(offersKey, (list) => removeListItem(list, space.id));
      await enter(space);
    },
    // No longer offered: the list then shows what still is. Or the person is a member by now, and only the answer to an
    // earlier attempt got lost: then the Space is among their own.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: offersKey });
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });
  return {
    join: (offer) => mutation.mutate({ params: { path: { spaceId: offer.id } } }),
    busy: mutation.isPending,
    spaceId: mutation.variables?.params.path.spaceId ?? null,
    error: mutation.isError ? mutation.error : null,
    reset: mutation.reset,
  };
}
