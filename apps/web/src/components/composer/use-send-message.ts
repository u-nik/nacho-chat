import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useDraftSync } from "@/components/drafts/use-draft-sync";
import type { ReadableSeconds } from "@/constants/self-deleting";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { OutgoingAttachment } from "@/lib/attachments";
import type { DraftSpot } from "@/lib/draft-sync";
import { placeKey } from "@/lib/message-drafts";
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
import { handOver, handOverAgain, settleChoice } from "@/lib/self-deleting-store";
import type { Message } from "@/types";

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
    // The message deletes itself: for how long whoever opens it can read it (specification 3.7).
    selfDeleting?: ReadableSeconds | null,
    marks?: MessageMarks,
  ) => void;
  // The same text under the same ID: if the first attempt did arrive after all, the server answers with the stored
  // message.
  retry: (entry: OutgoingMessage) => void;
  discard: (entry: OutgoingMessage) => void;
}

// What is known of a message on its way into a conversation. For the call that sends a self-deleting one that is all: the
// text stays in the outbox, which lets go of it as soon as the server has it. A mutation is remembered with its variables
// for a while.
interface Call {
  spaceId: string;
  conversationId: string;
  clientId: string;
  keepDraft: boolean;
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
  const { id: accountId } = useSignedInAccount();
  const drafts = useDraftSync();
  const outboxKey =
    threadRootId === null
      ? messageQueries.outbox(spaceId, conversationId).queryKey
      : threadQueries.outbox(spaceId, conversationId, threadRootId).queryKey;
  // A conversation's messages go out one after another: the order of writing is the order in the history. The read
  // state (use-read-state) and the drafts (draft-store.ts) join the same queue.
  const scope = sendScope(conversationId);

  // Response and error belong to the conversation of the call, even if the view shows another one by now.
  const arrived = (sent: Message, { spaceId, conversationId, keepDraft }: Omit<Call, "clientId">) => {
    applyMessage(queryClient, spaceId, sent, true);
    if (!keepDraft) {
      drafts.sent({ spaceId, conversationId, threadRootId: null });
    }
  };
  const refused = (error: unknown, { spaceId, conversationId, clientId, keepDraft }: Call) => {
    if (!keepDraft) {
      drafts.failed({ spaceId, conversationId, threadRootId: null });
    }
    queryClient.setQueryData(messageQueries.outbox(spaceId, conversationId).queryKey, (outbox) =>
      outbox === undefined ? outbox : failed(outbox, clientId, error),
    );
  };
  // What the composer chose for the message goes with it.
  const settleFor = (spot: DraftSpot, clientId: string) =>
    settleChoice(accountId, placeKey(spot), clientId, drafts.draft(spot).text === "");
  const message = $api.useMutation("post", MESSAGES_PATH, {
    scope,
    onSuccess: (sent, { params, body }) => arrived(sent, { ...params.path, keepDraft: body.keepDraft === true }),
    onError: (error, { params, body }) =>
      refused(error, { ...params.path, clientId: body.clientId, keepDraft: body.keepDraft === true }),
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

  const selfDeletingMessage = useMutation({
    scope,
    mutationFn: async ({ spaceId, conversationId, clientId, keepDraft }: Call) => {
      const entry = queryClient
        .getQueryData(messageQueries.outbox(spaceId, conversationId).queryKey)
        ?.find((candidate) => candidate.clientId === clientId);
      if (entry === undefined || entry.selfDeleting === null) {
        throw clientError("unknown", "The message is not in the outbox");
      }
      const { data } = await api.POST(MESSAGES_PATH, {
        params: { path: { spaceId, conversationId } },
        body: {
          clientId,
          body: entry.body,
          selfDeleting: { readableSeconds: entry.selfDeleting },
          ...sentMarks(entry.marks),
          ...(keepDraft && { keepDraft }),
        },
      });
      if (data === undefined) {
        throw clientError("unknown", "Response without body");
      }
      return data;
    },
    onSuccess: (sent, call) => {
      arrived(sent, call);
      settleFor({ spaceId: call.spaceId, conversationId: call.conversationId, threadRootId: null }, call.clientId);
    },
    onError: refused,
  });

  const post = (
    clientId: string,
    body: string,
    attachments: readonly OutgoingAttachment[],
    alsoInConversation: boolean,
    marks: MessageMarks,
    keepDraft: boolean,
    selfDeleting: ReadableSeconds | null,
  ) => {
    if (selfDeleting !== null) {
      selfDeletingMessage.mutate({ spaceId, conversationId, clientId, keepDraft });
      return;
    }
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
    send: (body, mentioned, attachments = [], alsoInConversation = false, selfDeleting = null, marks = NO_MARKS) => {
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
          selfDeleting,
          marks,
        ),
      );
      drafts.take(spot);
      if (selfDeleting !== null) {
        handOver(accountId, placeKey(spot), clientId, selfDeleting);
      }
      post(clientId, body, attachments, alsoInConversation, marks, false, selfDeleting);
    },
    retry: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : retried(outbox, entry.clientId),
      );
      const retaken = drafts.retake(spot);
      if (retaken && entry.selfDeleting !== null) {
        handOverAgain(accountId, placeKey(spot), entry.clientId, entry.selfDeleting);
      }
      post(
        entry.clientId,
        entry.body,
        entry.attachments,
        entry.alsoInConversation,
        entry.marks,
        !retaken,
        entry.selfDeleting,
      );
    },
    discard: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, entry.clientId),
      );
      drafts.discard(spot);
      settleFor(spot, entry.clientId);
    },
  };
}
