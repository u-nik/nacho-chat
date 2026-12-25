import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDue } from "@/lib/format";
import { reportMutationError } from "@/lib/queries/client";
import { adoptSaved, dropSaved, reloadSaved, savedQueries } from "@/lib/queries/saved";
import { useLocale, useMessages } from "@/messages";

export const SAVED_MESSAGE_PATH = "/api/v1/spaces/{spaceId}/saved-messages/{messageId}";

export interface SavedActions {
  // Saves a message for the person alone; one they have saved already stays as it is.
  save: (messageId: string) => void;
  // Sets when to be reminded of a message, saving it if need be; null takes the reminder away.
  remind: (messageId: string, at: Date | null) => void;
  // Takes a message out of what the person saved.
  remove: (messageId: string) => void;
}

// The person's own saved messages: from the menu of a message and from the "Saved" view. The response is in the cache at
// once; then what shows them reloads, after an error too.
export function useSavedActions(spaceId: string): SavedActions {
  const messages = useMessages();
  const locale = useLocale();
  const queryClient = useQueryClient();
  const reload = () => reloadSaved(queryClient, spaceId);

  const { mutate: put } = $api.useMutation("put", SAVED_MESSAGE_PATH, {
    onSuccess: (saved, variables) => {
      const texts = messages.saved;
      adoptSaved(queryClient, spaceId, saved);
      const { remindAt } = variables.body;
      if (typeof remindAt === "string") {
        toast.success(texts.reminderSet(formatDue(locale, remindAt, new Date())), { testId: "toast-reminder-set" });
      } else if (remindAt === null) {
        toast.success(texts.reminderRemoved, { testId: "toast-reminder-removed" });
      }
    },
    onError: (error, variables) => {
      const texts = messages.saved;
      reportMutationError(variables.body.remindAt === undefined ? texts.saveFailed : texts.reminderFailed, error, {
        limit_reached: texts.limit(LIMITS.savedMessagesPerMember),
        precondition_failed: texts.changed,
        // The entry came from another device, and this one does not know it yet.
        precondition_required: texts.changed,
      });
    },
    onSettled: reload,
  });

  const { mutate: remove } = $api.useMutation("delete", SAVED_MESSAGE_PATH, {
    onSuccess: (_nothing, variables) => {
      dropSaved(queryClient, spaceId, variables.params.path.messageId);
      toast.success(messages.saved.removed, { testId: "toast-saved-removed" });
    },
    onError: (error, variables) => {
      // Another device was faster: the entry is gone, as the person wanted.
      if (hasErrorCode(error, "not_found")) {
        dropSaved(queryClient, spaceId, variables.params.path.messageId);
        return;
      }
      reportMutationError(messages.saved.removeFailed, error);
    },
    onSettled: reload,
  });

  return useMemo(() => {
    const path = (messageId: string) => ({ path: { spaceId, messageId } });
    return {
      save: (messageId) => put({ params: path(messageId), body: {} }),
      remind: (messageId, at) => {
        const marks = queryClient.getQueryData(savedQueries.marks(spaceId).queryKey);
        const etag = marks?.items.find((mark) => mark.messageId === messageId)?.etag;
        put({
          params: { ...path(messageId), ...(etag === undefined ? {} : { header: { "If-Match": etag } }) },
          body: { remindAt: at === null ? null : at.toISOString() },
        });
      },
      remove: (messageId) => remove({ params: path(messageId) }),
    };
  }, [spaceId, queryClient, put, remove]);
}

// Whether a change to a saved message is on its way: the rows of the "Saved" view wait for it.
export function useSavedBusy(): boolean {
  const putting = useIsMutating({ mutationKey: ["put", SAVED_MESSAGE_PATH] });
  const removing = useIsMutating({ mutationKey: ["delete", SAVED_MESSAGE_PATH] });
  return putting + removing > 0;
}
