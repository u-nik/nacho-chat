import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { forgetSession } from "@/lib/queries/session";

interface SignOut {
  signOut: () => void;
  // The action stays disabled until the view is left, not just until the response.
  busy: boolean;
  // The error on which signing out failed; otherwise null.
  error: unknown;
}

export function useSignOut(): SignOut {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const leave = () => {
    forgetSession(queryClient);
    // Whoever signs out has already decided against unsaved input.
    void navigate({ to: "/signed-out", ignoreBlocker: true });
  };

  const mutation = $api.useMutation("delete", "/api/v1/session", {
    onSuccess: leave,
    onError: (error) => {
      // The session has already ended, for example from another tab: the goal is reached.
      if (hasErrorCode(error, "unauthenticated")) {
        leave();
      }
    },
  });

  const alreadySignedOut = hasErrorCode(mutation.error, "unauthenticated");
  return {
    signOut: () => mutation.mutate({}),
    busy: mutation.isPending || mutation.isSuccess || alreadySignedOut,
    error: mutation.isError && !alreadySignedOut ? mutation.error : null,
  };
}
