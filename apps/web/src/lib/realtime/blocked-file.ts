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

// Tells the person who uploaded a file why it is blocked; everyone else sees only "Blocked" on the attachment. If the
// file is still attached to the composer, it no longer goes out with the message. The file's ID keeps the notice
// unique, even if several connections hear the same event.
export async function tellBlocked(queryClient: QueryClient, event: FileBlockedEvent): Promise<void> {
  markBlocked(event.fileId);
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  const lines = [messages.files.blockedReason];
  // The composer the file is attached to knows the name; otherwise it comes over REST like all data, not with the
  // event.
  let name = pendingAttachment(event.fileId)?.name;
  if (name === undefined) {
    try {
      name = (await queryClient.fetchQuery(fileQueries.detail(event.spaceId, event.fileId))).name;
    } catch (error) {
      // The notice still says that the file is blocked; why its name is missing is stated below it.
      const description = describeError(error, messages.errors);
      lines.push(messages.files.blockedNameMissing({ reason: description.title }));
      if (description.requestId !== "") {
        lines.push(messages.errorView.reference({ requestId: description.requestId }));
      }
    }
  }
  toast.error(name === undefined ? messages.files.blockedNoticeUnnamed : messages.files.blockedNotice({ name }), {
    id: `file-blocked-${event.fileId}`,
    description: lines.join("\n"),
    duration: ERROR_TOAST_MS,
    testId: "toast-file-blocked",
  });
}

// After the connection drops: a `file.blocked` that fell into the gap will not arrive any more. Every file still
// attached and ready on a composer therefore asks for its state. If the request fails, the file stays as it is: if it
// is blocked after all, the server rejects the message with it, and the outgoing message shows as not sent, with the
// error, but without saying which file it was. This is accepted for the case where both happen at once, the missed
// event and the failed request.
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
