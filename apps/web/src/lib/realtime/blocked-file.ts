import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { $api } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { markBlocked, pendingAttachment } from "@/lib/attachment-store";
import { accountQueries } from "@/lib/queries/account";
import { messagesFor } from "@/messages";

type FileBlockedEvent = components["schemas"]["FileBlockedEvent"];

// Sagt der Person, die eine Datei hochgeladen hat, warum sie blockiert ist; alle anderen sehen nur „Blockiert“ am Anhang. Hängt die Datei noch am Eingabefeld, geht sie nicht mehr mit hinaus. Die Kennung der Datei hält den Hinweis einmalig, auch wenn mehrere Verbindungen dasselbe hören.
export async function tellBlocked(queryClient: QueryClient, event: FileBlockedEvent): Promise<void> {
  markBlocked(event.fileId);
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  const lines = [messages.files.blockedReason];
  // Den Namen kennt das Eingabefeld, an dem die Datei hängt; sonst kommt er wie alle Daten über REST, nicht mit dem Event.
  let name = pendingAttachment(event.fileId)?.name;
  if (name === undefined) {
    try {
      const path = { spaceId: event.spaceId, fileId: event.fileId };
      name = (
        await queryClient.fetchQuery(
          $api.queryOptions("get", "/api/v1/spaces/{spaceId}/files/{fileId}", { params: { path } }),
        )
      ).name;
    } catch (error) {
      // Dass die Datei blockiert ist, sagt der Hinweis trotzdem; warum ihr Name fehlt, steht darunter.
      const description = describeError(error, messages.errors);
      lines.push(messages.files.blockedNameMissing(description.title));
      if (description.requestId !== "") {
        lines.push(messages.errorView.reference(description.requestId));
      }
    }
  }
  toast.error(name === undefined ? messages.files.blockedNoticeUnnamed : messages.files.blockedNotice(name), {
    id: `file-blocked-${event.fileId}`,
    description: lines.join("\n"),
    duration: ERROR_TOAST_MS,
    testId: "toast-file-blocked",
  });
}
