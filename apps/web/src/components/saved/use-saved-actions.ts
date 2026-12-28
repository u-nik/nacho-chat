import { type QueryClient, useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDue } from "@/lib/format";
import { reportMutationError } from "@/lib/queries/client";
import { adoptSaved, dropSaved, reloadSaved, savedQueries } from "@/lib/queries/saved";
import { useLocale, useMessages } from "@/messages";

const SAVED_MESSAGE_PATH = "/api/v1/spaces/{spaceId}/saved-messages/{messageId}";

export interface SavedActions {
  // Saves a message for the person alone; one they have saved already stays as it is.
  save: (messageId: string) => void;
  // Sets when to be reminded of a message, saving it if need be; null takes the reminder away. `etag`: the entry as the
  // person sees it, where they see one; without it, the entry the history marks counts.
  remind: (messageId: string, at: Date | null, etag?: string) => void;
  // Takes a message out of what the person saved.
  remove: (messageId: string) => void;
}

interface Change {
  messageId: string;
  // Missing where the message is only saved.
  remindAt?: string | null;
  // The entry as the person sees it, where they see one.
  etag?: string;
}

// The changes of a Space go out one after the other: whoever saves a message and picks a reminder before the first
// answer is there changes the entry that one brings.
function inTurn(spaceId: string) {
  return { id: `saved:${spaceId}` };
}

// Saves a message or sets its reminder. Without an ETag of the caller, that of the entry the history marks counts, as it
// is when the request goes out: a change before it may just have brought the entry.
export function putSaved(queryClient: QueryClient, spaceId: string) {
  return {
    mutationKey: ["put", SAVED_MESSAGE_PATH],
    scope: inTurn(spaceId),
    mutationFn: async ({ messageId, remindAt, etag }: Change) => {
      const marks = queryClient.getQueryData(savedQueries.marks(spaceId).queryKey);
      const seen = etag ?? marks?.items.find((mark) => mark.messageId === messageId)?.etag;
      const { data } = await api.PUT(SAVED_MESSAGE_PATH, {
        params: {
          path: { spaceId, messageId },
          ...(remindAt === undefined || seen === undefined ? {} : { header: { "If-Match": seen } }),
        },
        body: remindAt === undefined ? {} : { remindAt },
      });
      return data;
    },
  };
}

// The person's own saved messages: from the menu of a message and from the "Saved" view. The response is in the cache at
// once; then what shows them reloads, after an error too.
export function useSavedActions(spaceId: string): SavedActions {
  const messages = useMessages();
  const locale = useLocale();
  const queryClient = useQueryClient();
  const reload = () => reloadSaved(queryClient, spaceId);

  const { mutate: put } = useMutation({
    ...putSaved(queryClient, spaceId),
    onSuccess: (saved, { remindAt }) => {
      const texts = messages.saved;
      if (saved !== undefined) {
        adoptSaved(queryClient, spaceId, saved);
      }
      if (remindAt === undefined) {
        toast.success(texts.saved, { testId: "toast-saved" });
      } else if (remindAt === null) {
        toast.success(texts.reminderRemoved, { testId: "toast-reminder-removed" });
      } else {
        toast.success(texts.reminderSet({ when: formatDue(locale, remindAt, new Date()) }), {
          testId: "toast-reminder-set",
        });
      }
    },
    onError: (error, { remindAt }) => {
      const texts = messages.saved;
      reportMutationError(remindAt === undefined ? texts.saveFailed : texts.reminderFailed, error, {
        limit_reached: texts.limit({ max: LIMITS.savedMessagesPerMember }),
        precondition_failed: texts.changed,
        // The entry came from another device, and this one does not know it yet.
        precondition_required: texts.changed,
      });
    },
    onSettled: reload,
  });

  const { mutate: remove } = useMutation({
    mutationKey: ["delete", SAVED_MESSAGE_PATH],
    scope: inTurn(spaceId),
    mutationFn: async (messageId: string) => {
      await api.DELETE(SAVED_MESSAGE_PATH, { params: { path: { spaceId, messageId } } });
    },
    onSuccess: (_nothing, messageId) => {
      dropSaved(queryClient, spaceId, messageId);
      toast.success(messages.saved.removed, { testId: "toast-saved-removed" });
    },
    onError: (error, messageId) => {
      // Another device was faster: the entry is gone, as the person wanted.
      if (hasErrorCode(error, "not_found")) {
        dropSaved(queryClient, spaceId, messageId);
        return;
      }
      reportMutationError(messages.saved.removeFailed, error);
    },
    onSettled: reload,
  });

  return useMemo(
    () => ({
      save: (messageId) => put({ messageId }),
      remind: (messageId, at, etag) =>
        put({
          messageId,
          remindAt: at === null ? null : at.toISOString(),
          ...(etag === undefined ? {} : { etag }),
        }),
      remove: (messageId) => remove(messageId),
    }),
    [put, remove],
  );
}

// Whether a change to a saved message is on its way: the rows of the "Saved" view wait for it.
export function useSavedBusy(): boolean {
  const putting = useIsMutating({ mutationKey: ["put", SAVED_MESSAGE_PATH] });
  const removing = useIsMutating({ mutationKey: ["delete", SAVED_MESSAGE_PATH] });
  return putting + removing > 0;
}
