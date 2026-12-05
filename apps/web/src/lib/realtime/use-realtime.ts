import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { reloadStart } from "@/lib/queries/bootstrap";
import { forgetSession } from "@/lib/queries/session";
import { applyEvent, reloadAfterInterruption } from "./cache";
import { connectRealtime } from "./connection";
import { useRealtimeStore } from "./store";

// Die Verbindung läuft über dieselbe Origin wie die Anwendung; der Ingress leitet /ws an realtime.
const SOCKET_PATH = "/ws";

// Die einzige Stelle, an der Events gelesen werden: Der Build geht in den Store der Verbindung, alles andere über `applyEvent` in den Query-Cache.
export function useRealtime(): void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const setStatus = useRealtimeStore((state) => state.setStatus);
  const setServerBuild = useRealtimeStore((state) => state.setServerBuild);

  useEffect(() => {
    const sessionEnded = () => {
      forgetSession(queryClient);
      void navigate({ to: "/signed-out", ignoreBlocker: true });
    };

    let greeted = false;

    return connectRealtime(SOCKET_PATH, {
      onStatus: setStatus,
      onEvent: (event) => {
        if (event.type === "hello") {
          setServerBuild(event.build);
          // Erst ab dem ersten Gruß hört der Tab Events; was zwischen dem Start und ihm geschah, holt der Start einmal nach. Spätere Grüße folgen einem Abriss (onReconnected).
          if (!greeted) {
            greeted = true;
            void reloadStart(queryClient);
          }
        }
        applyEvent(queryClient, event);
      },
      onReconnected: () => reloadAfterInterruption(queryClient),
      onRejected: () => {
        queryClient.fetchQuery({ ...accountQueries.current(), staleTime: 0 }).catch((error: unknown) => {
          if (hasErrorCode(error, "unauthenticated")) {
            sessionEnded();
          }
        });
      },
      onSessionEnded: sessionEnded,
    });
  }, [queryClient, navigate, setStatus, setServerBuild]);
}
