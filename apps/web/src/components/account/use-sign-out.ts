import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { forgetSession } from "@/lib/queries/session";

interface SignOut {
  signOut: () => void;
  // Gesperrt bleibt die Aktion bis zum Verlassen der Ansicht, nicht nur bis zur Antwort.
  busy: boolean;
  // Der Fehler, an dem das Abmelden gescheitert ist; sonst null.
  error: unknown;
}

export function useSignOut(): SignOut {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const leave = () => {
    forgetSession(queryClient);
    // Wer sich abmeldet, hat sich gegen ungespeicherte Eingaben schon entschieden.
    void navigate({ to: "/signed-out", ignoreBlocker: true });
  };

  const mutation = $api.useMutation("delete", "/api/v1/session", {
    onSuccess: leave,
    onError: (error) => {
      // Die Session ist schon beendet, etwa aus einem anderen Tab: Das Ziel ist erreicht.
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
