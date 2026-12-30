import { useQueryClient } from "@tanstack/react-query";
import { useDraftSync } from "@/components/drafts/use-draft-sync";
import { $api } from "@/lib/api/client";
import type { OutgoingAttachment } from "@/lib/attachments";
import {
  failed,
  type OutgoingCustomEmoji,
  type OutgoingGroupMention,
  type OutgoingMention,
  type OutgoingMessage,
  queued,
  retried,
  settled,
} from "@/lib/outbox";
import { type MessageMarks, NO_MARKS, sentMarks } from "@/lib/priority";
import { sendScope } from "@/lib/queries/draft-store";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage } from "@/lib/queries/sync";
import { threadQueries } from "@/lib/queries/threads";

const MESSAGES_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages";
const REPLIES_PATH = `${MESSAGES_PATH}/{messageId}/replies` as const;

// Whom the text mentions, with the names from the composer: this way the message shows them before the server confirms
// it.
export interface SendMentions {
  mentions: readonly OutgoingMention[];
  mentionsAll: boolean;
  groupMentions: readonly OutgoingGroupMention[];
  // The emoji of the Space the text shows, from the Space's list.
  customEmoji?: readonly OutgoingCustomEmoji[];
}

export interface SendMessage {
  // `attachments`: files that are already uploaded and go out with the message. `alsoInConversation`: a reply goes to
  // the conversation as well. `marks`: the priority of a message of the conversation, and whether it asks to be
  // acknowledged; a reply has neither.
  send: (
    body: string,
    mentioned?: SendMentions,
    attachments?: readonly OutgoingAttachment[],
    alsoInConversation?: boolean,
    marks?: MessageMarks,
  ) => void;
  // The same text under the same ID: if the first attempt did arrive after all, the server answers with the stored
  // message.
  retry: (entry: OutgoingMessage) => void;
  discard: (entry: OutgoingMessage) => void;
}

// Sending is optimistic: the message is in the cache at once with its client ID until the response or the event
// replaces it; a failure stays there. With `threadRootId` it goes into that thread as a reply. The message takes the
// draft of its composer along: the server deletes it as it stores the message, unless something new has been begun there
// before a failed message is tried again (`keepDraft`).
export function useSendMessage(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null = null,
): SendMessage {
  const queryClient = useQueryClient();
  const drafts = useDraftSync();
  const outboxKey =
    threadRootId === null
      ? messageQueries.outbox(spaceId, conversationId).queryKey
      : threadQueries.outbox(spaceId, conversationId, threadRootId).queryKey;
  // A conversation's messages go out one after another: the order of writing is the order in the history. The read
  // state (use-read-state) and the drafts (draft-store.ts) join the same queue.
  const scope = sendScope(conversationId);

  // Response and error belong to the conversation of the call, even if the view shows another one by now.
  const message = $api.useMutation("post", MESSAGES_PATH, {
    scope,
    onSuccess: (sent, variables) => {
      const { path } = variables.params;
      applyMessage(queryClient, path.spaceId, sent, true);
      if (variables.body.keepDraft !== true) {
        drafts.sent({ ...path, threadRootId: null });
      }
    },
    onError: (error, variables) => {
      const { path } = variables.params;
      if (variables.body.keepDraft !== true) {
        drafts.failed({ ...path, threadRootId: null });
      }
      queryClient.setQueryData(messageQueries.outbox(path.spaceId, path.conversationId).queryKey, (outbox) =>
        outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error),
      );
    },
  });
  const reply = $api.useMutation("post", REPLIES_PATH, {
    scope,
    onSuccess: (sent, variables) => {
      const { spaceId, conversationId, messageId } = variables.params.path;
      applyMessage(queryClient, spaceId, sent, true);
      if (variables.body.keepDraft !== true) {
        drafts.sent({ spaceId, conversationId, threadRootId: messageId });
      }
    },
    onError: (error, variables) => {
      const { path } = variables.params;
      if (variables.body.keepDraft !== true) {
        drafts.failed({ spaceId: path.spaceId, conversationId: path.conversationId, threadRootId: path.messageId });
      }
      queryClient.setQueryData(
        threadQueries.outbox(path.spaceId, path.conversationId, path.messageId).queryKey,
        (outbox) => (outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error)),
      );
    },
  });

  const post = (
    clientId: string,
    body: string,
    attachments: readonly OutgoingAttachment[],
    alsoInConversation: boolean,
    marks: MessageMarks,
    keepDraft: boolean,
  ) => {
    const content = {
      clientId,
      body,
      ...(keepDraft && { keepDraft }),
      ...(attachments.length > 0 && { attachments: attachments.map((file) => file.id) }),
    };
    if (threadRootId === null) {
      message.mutate({ params: { path: { spaceId, conversationId } }, body: { ...content, ...sentMarks(marks) } });
    } else {
      reply.mutate({
        params: { path: { spaceId, conversationId, messageId: threadRootId } },
        body: { ...content, ...(alsoInConversation && { alsoInConversation }) },
      });
    }
  };

  const spot = { spaceId, conversationId, threadRootId };

  return {
    send: (body, mentioned, attachments = [], alsoInConversation = false, marks = NO_MARKS) => {
      const clientId = crypto.randomUUID();
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        queued(
          outbox ?? [],
          clientId,
          body,
          new Date(),
          mentioned?.mentions,
          mentioned?.mentionsAll,
          attachments,
          mentioned?.groupMentions,
          mentioned?.customEmoji,
          alsoInConversation,
          marks,
        ),
      );
      drafts.take(spot);
      post(clientId, body, attachments, alsoInConversation, marks, false);
    },
    retry: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : retried(outbox, entry.clientId),
      );
      post(entry.clientId, entry.body, entry.attachments, entry.alsoInConversation, entry.marks, !drafts.retake(spot));
    },
    discard: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, entry.clientId),
      );
      drafts.discard(spot);
    },
  };
}
