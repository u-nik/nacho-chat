import { useQueryClient } from "@tanstack/react-query";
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
  // the conversation as well.
  send: (
    body: string,
    mentioned?: SendMentions,
    attachments?: readonly OutgoingAttachment[],
    alsoInConversation?: boolean,
  ) => void;
  // The same text under the same ID: if the first attempt did arrive after all, the server answers with the stored
  // message.
  retry: (entry: OutgoingMessage) => void;
  discard: (entry: OutgoingMessage) => void;
}

// Sending is optimistic: the message is in the cache at once with its client ID until the response or the event
// replaces it; a failure stays there. With `threadRootId` it goes into that thread as a reply.
export function useSendMessage(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null = null,
): SendMessage {
  const queryClient = useQueryClient();
  const outboxKey =
    threadRootId === null
      ? messageQueries.outbox(spaceId, conversationId).queryKey
      : threadQueries.outbox(spaceId, conversationId, threadRootId).queryKey;
  // A conversation's messages go out one after another: the order of writing is the order in the history. The read
  // state (use-read-state) joins the same queue.
  const scope = { id: `send:${conversationId}` };

  // Response and error belong to the conversation of the call, even if the view shows another one by now.
  const message = $api.useMutation("post", MESSAGES_PATH, {
    scope,
    onSuccess: (sent, variables) => applyMessage(queryClient, variables.params.path.spaceId, sent, true),
    onError: (error, variables) => {
      const { path } = variables.params;
      queryClient.setQueryData(messageQueries.outbox(path.spaceId, path.conversationId).queryKey, (outbox) =>
        outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error),
      );
    },
  });
  const reply = $api.useMutation("post", REPLIES_PATH, {
    scope,
    onSuccess: (sent, variables) => applyMessage(queryClient, variables.params.path.spaceId, sent, true),
    onError: (error, variables) => {
      const { path } = variables.params;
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
  ) => {
    const content = {
      clientId,
      body,
      ...(attachments.length > 0 && { attachments: attachments.map((file) => file.id) }),
    };
    if (threadRootId === null) {
      message.mutate({ params: { path: { spaceId, conversationId } }, body: content });
    } else {
      reply.mutate({
        params: { path: { spaceId, conversationId, messageId: threadRootId } },
        body: { ...content, ...(alsoInConversation && { alsoInConversation }) },
      });
    }
  };

  return {
    send: (body, mentioned, attachments = [], alsoInConversation = false) => {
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
        ),
      );
      post(clientId, body, attachments, alsoInConversation);
    },
    retry: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : retried(outbox, entry.clientId),
      );
      post(entry.clientId, entry.body, entry.attachments, entry.alsoInConversation);
    },
    discard: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, entry.clientId),
      );
    },
  };
}
