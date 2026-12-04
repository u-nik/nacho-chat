import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { publicConfig } from "@/lib/public-config";
import { versionQueries } from "@/lib/queries/version";
import { useRealtimeStore } from "@/lib/realtime/store";
import { readSessionNumber, writeSessionNumber } from "@/lib/storage";
import { differingBuild, shouldReload } from "@/lib/version";

// Ohne WebSocket-Verbindung erfährt der Tab nur hierüber von einem neuen Release.
const VERSION_POLL_MS = 5 * 60 * 1000;
const RECHECK_MS = 60 * 1000;

function isEditing(): boolean {
  const element = document.activeElement;
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

// Lädt die Seite neu, sobald der Server einen anderen Build meldet und gerade niemand arbeitet.
export function useVersionReload(): void {
  const queryClient = useQueryClient();
  const socketBuild = useRealtimeStore((state) => state.serverBuild);
  const { data } = useQuery({ ...versionQueries.current(), refetchInterval: VERSION_POLL_MS });
  const serverBuild = differingBuild(publicConfig.build, [socketBuild, data?.build]);

  useEffect(() => {
    if (serverBuild === null) {
      return;
    }
    const check = () => {
      const now = Date.now();
      const reload = shouldReload({
        clientBuild: publicConfig.build,
        serverBuild,
        lastReloadAt: readSessionNumber("reload-at"),
        now,
        busy: queryClient.isMutating() > 0 || isEditing(),
      });
      if (reload) {
        writeSessionNumber("reload-at", now);
        window.location.reload();
      }
    };
    check();
    // Was gerade nicht passt (jemand tippt, die Sperrzeit läuft), wird nachgeholt.
    const timer = window.setInterval(check, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [serverBuild, queryClient]);
}
