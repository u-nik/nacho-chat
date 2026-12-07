import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { describeError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { markBlocked, pendingAttachment, pendingReadyFiles } from "@/lib/attachment-store";
import { accountQueries } from "@/lib/queries/account";
import { fileQueries } from "@/lib/queries/files";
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
      name = (await queryClient.fetchQuery(fileQueries.detail(event.spaceId, event.fileId))).name;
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

// Nach einem Abriss der Verbindung: Ein `file.blocked`, das in die Lücke fiel, kommt nicht mehr. Jede Datei, die noch bereit am Eingabefeld hängt, fragt deshalb ihren Stand nach. Scheitert die Frage, bleibt die Datei, wie sie ist: Ist sie doch blockiert, lehnt der Server die Nachricht mit ihr ab, und die ausgehende Nachricht steht als nicht gesendet da, mit dem Fehler, aber ohne zu sagen, welche Datei es war. Beides zugleich, das verpasste Event und die gescheiterte Frage, nimmt sie dafür in Kauf.
export async function recheckBlocked(queryClient: QueryClient): Promise<void> {
  await Promise.allSettled(
    pendingReadyFiles().map(async ({ spaceId, fileId }) => {
      const file = await queryClient.fetchQuery({ ...fileQueries.detail(spaceId, fileId), staleTime: 0 });
      if (file.status === "blocked") {
        await tellBlocked(queryClient, { type: "file.blocked", spaceId, fileId });
      }
    }),
  );
}
