import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import type { OutgoingAttachment } from "@/lib/attachments";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { formatDue } from "@/lib/format";
import { type MessageMarks, sentMarks } from "@/lib/priority";
import { sendScope } from "@/lib/queries/draft-store";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { withScheduled } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";

const SCHEDULED_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/scheduled-messages";

export interface ScheduleMessage {
  // `body` as the server stores it, `attachments` already uploaded. `alsoInConversation`: a reply goes to the
  // conversation as well. `marks`: the priority the message goes out with, and whether it asks to be acknowledged.
  // `onDone` runs once the server has accepted it.
  schedule: (
    body: string,
    at: Date,
    attachments: readonly OutgoingAttachment[],
    alsoInConversation: boolean,
    marks: MessageMarks,
    onDone?: () => void,
  ) => void;
  running: boolean;
  // What the last attempt failed on; text and files then stay in the composer.
  error: unknown;
  dismiss: () => void;
  // The text in the field has changed: what goes out next is a new message, even with the same wording.
  forget: () => void;
}

// Schedules the composer's message for later, into the conversation or, with `threadRootId`, as a reply in that thread.
// Text and files stay in the composer until the server has accepted it (`onScheduled`). A repeated attempt with the
// same text, files, places and marks carries the ID of the first: if that one did arrive, the server answers with the
// stored message.
export function useScheduleMessage(
  space: Space,
  conversationId: string,
  threadRootId: string | null,
  onScheduled: () => void,
): ScheduleMessage {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const texts = useMessages().scheduled;
  const locale = useLocale();
  const attempt = useRef<CommandAttempt | null>(null);
  const { mutate, isPending, error, reset } = $api.useMutation("post", SCHEDULED_PATH, {
    // Behind the saving of the draft (draft-store.ts): the server deletes it with this call.
    scope: sendScope(conversationId),
    onSuccess: (scheduled, variables) => {
      const { spaceId } = variables.params.path;
      if (attempt.current?.clientId === variables.body.clientId) {
        attempt.current = null;
      }
      const listKey = scheduledQueries.list(spaceId).queryKey;
      queryClient.setQueryData(listKey, (list) => withScheduled(list, scheduled));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      onScheduled();
      // The time the server stored: after a repeated attempt it is the one of the first.
      toast.success(texts.scheduledFor({ when: formatDue(locale, scheduled.sendAt, new Date()) }), {
        testId: "toast-scheduled",
        action: {
          label: texts.show,
          onClick: () =>
            void navigate({ to: "/s/$slug/drafts", params: { slug: space.slug }, search: { tab: "scheduled" } }),
        },
      });
    },
    // Perhaps the attempt did arrive and only the response did not: the list shows what the server has.
    onError: (_error, variables) => {
      const listKey = scheduledQueries.list(variables.params.path.spaceId).queryKey;
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    },
  });
  return {
    schedule: (body, at, attachments, alsoInConversation, marks, onDone) => {
      const fileIds = attachments.map((file) => file.id);
      const content = JSON.stringify([body, fileIds, alsoInConversation, sentMarks(marks)]);
      attempt.current = nextAttempt(attempt.current, content, () => crypto.randomUUID());
      mutate(
        {
          params: { path: { spaceId: space.id, conversationId } },
          body: {
            clientId: attempt.current.clientId,
            body,
            sendAt: at.toISOString(),
            ...(threadRootId === null ? {} : { threadRootId }),
            ...(alsoInConversation ? { alsoInConversation } : {}),
            ...sentMarks(marks),
            ...(fileIds.length > 0 ? { attachments: fileIds } : {}),
          },
        },
        onDone === undefined ? undefined : { onSuccess: onDone },
      );
    },
    running: isPending,
    error,
    dismiss: reset,
    forget: () => {
      attempt.current = null;
    },
  };
}
