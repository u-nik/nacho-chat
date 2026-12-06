import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { hasPendingAttachments } from "@/lib/attachment-store";
import { publicConfig } from "@/lib/public-config";
import { dropOrphanedAttachments } from "@/lib/queries/attachments";
import { versionQueries } from "@/lib/queries/version";
import { useRealtimeStore } from "@/lib/realtime/store";
import { readSessionNumber, writeSessionNumber } from "@/lib/storage";
import { differingBuild, shouldReload } from "@/lib/version";

// Ohne WebSocket-Verbindung erfährt der Tab nur hierüber von einem neuen Release.
const VERSION_POLL_MS = 5 * 60 * 1000;
const RECHECK_MS = 60 * 1000;

// Offene Dialoge und Menüs sowie Formulare mit ungespeicherten Eingaben (`data-unsaved`).
const WORK_IN_PROGRESS = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-unsaved]';

function isEditing(): boolean {
  const element = document.activeElement;
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable) ||
    document.querySelector(WORK_IN_PROGRESS) !== null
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
    let stopped = false;
    let checking = false;
    const ready = (busy: boolean) =>
      shouldReload({
        clientBuild: publicConfig.build,
        serverBuild,
        lastReloadAt: readSessionNumber("reload-at"),
        now: Date.now(),
        busy: busy || queryClient.isMutating() > 0 || isEditing(),
      });
    const check = async () => {
      if (checking || !ready(false)) {
        return;
      }
      checking = true;
      try {
        // Eine Datei am Eingabefeld, hochgeladen oder unterwegs, wäre nach dem Neuladen weg; es sei denn, es gibt das Feld nicht mehr.
        if (hasPendingAttachments()) {
          await dropOrphanedAttachments(queryClient);
        }
        if (!stopped && ready(hasPendingAttachments())) {
          writeSessionNumber("reload-at", Date.now());
          window.location.reload();
        }
      } finally {
        checking = false;
      }
    };
    void check();
    // Was gerade nicht passt (jemand tippt, die Sperrzeit läuft), wird nachgeholt.
    const timer = window.setInterval(() => void check(), RECHECK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [serverBuild, queryClient]);
}
