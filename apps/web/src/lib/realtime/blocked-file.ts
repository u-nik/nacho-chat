import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { components } from "@/lib/api/schema";
import { markBlocked } from "@/lib/attachment-store";
import { accountQueries } from "@/lib/queries/account";
import { messagesFor } from "@/messages";

type FileBlockedEvent = components["schemas"]["FileBlockedEvent"];

// So lange wie ein Fehler (lib/queries/client.ts): Der Hinweis kommt ohne Zutun der Person und soll sich lesen lassen.
const BLOCKED_TOAST_MS = 10_000;

// Sagt der Person, die eine Datei hochgeladen hat, warum sie blockiert ist; alle anderen sehen nur „Blockiert“ am Anhang. Hängt die Datei noch am Eingabefeld, geht sie nicht mehr mit hinaus. Die Kennung der Datei hält den Hinweis einmalig, auch wenn mehrere Verbindungen dasselbe hören.
export function tellBlocked(queryClient: QueryClient, event: FileBlockedEvent): void {
  markBlocked(event.fileId);
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  toast.error(messages.files.blockedNotice(event.name), {
    id: `file-blocked-${event.fileId}`,
    description: messages.files.blockedReason,
    duration: BLOCKED_TOAST_MS,
    testId: "toast-file-blocked",
  });
}
