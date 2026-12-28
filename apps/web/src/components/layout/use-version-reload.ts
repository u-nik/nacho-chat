import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { hasPendingAttachments } from "@/lib/attachment-store";
import { useCallStore } from "@/lib/call-session";
import { hasPendingClips } from "@/lib/clip-recorder";
import { isImportUploading } from "@/lib/import-upload";
import { isPlaying } from "@/lib/playback";
import { publicConfig } from "@/lib/public-config";
import { dropOrphanedAttachments } from "@/lib/queries/attachments";
import { versionQueries } from "@/lib/queries/version";
import { useRealtimeStore } from "@/lib/realtime/store";
import { readSessionNumber, writeSessionNumber } from "@/lib/storage";
import { differingBuild, shouldReload } from "@/lib/version";

// Without a WebSocket connection, this is the only way the tab learns about a new release.
const VERSION_POLL_MS = 5 * 60 * 1000;
const RECHECK_MS = 60 * 1000;

// Open dialogs and menus as well as forms with unsaved input (`data-unsaved`). A call counts too: the reload would end
// it for the person, and the page does not join again by itself (3.29). So do audio or video that plays, and the export
// of a Slack workspace on its way to the server (3.34), which can take an hour.
const WORK_IN_PROGRESS = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-unsaved]';

function isEditing(): boolean {
  const element = document.activeElement;
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable) ||
    document.querySelector(WORK_IN_PROGRESS) !== null ||
    useCallStore.getState().status !== "idle" ||
    isPlaying() ||
    isImportUploading()
  );
}

function holdsFiles(): boolean {
  return hasPendingAttachments() || hasPendingClips();
}

// Reloads the page as soon as the server reports a different build and nobody is working right now.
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
        // A file on the composer, uploaded or on its way, and a clip would be gone after the reload; unless the composer
        // no longer exists.
        if (holdsFiles()) {
          await dropOrphanedAttachments(queryClient);
        }
        if (!stopped && ready(holdsFiles())) {
          writeSessionNumber("reload-at", Date.now());
          window.location.reload();
        }
      } finally {
        checking = false;
      }
    };
    void check();
    // Whatever does not fit right now (someone is typing, the lock period is running) is caught up on later.
    const timer = window.setInterval(() => void check(), RECHECK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [serverBuild, queryClient]);
}
