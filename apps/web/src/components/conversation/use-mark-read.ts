import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { type AlertOptions, alert } from "@/lib/alertdialog";
import { api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { reloadAllRead, showAllRead } from "@/lib/queries/sync";
import { readAllCalls } from "@/lib/read-state";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

const READ_ALL_PATH = "/api/v1/spaces/{spaceId}/read-all" satisfies keyof paths;

// null: everything in the Space.
type Marked = readonly string[] | null;

const markReadKey = (spaceId: string) => ["post", READ_ALL_PATH, spaceId] as const;

// When this page last asked for this conversation to be marked as read, of what the server has done; 0: not lately.
export function useMarkedReadAt(spaceId: string, conversationId: string): number {
  const times = useMutationState({
    filters: { mutationKey: markReadKey(spaceId), status: "success" },
    select: ({ state }) => (((state.variables as Marked)?.includes(conversationId) ?? true) ? state.submittedAt : 0),
  });
  return Math.max(0, ...times);
}

interface MarkRead {
  conversation: (conversation: Conversation) => void;
  // The conversations of a section of the sidebar, and everything in the Space: both ask first, there is no way back.
  section: (
    name: string,
    conversations: readonly Conversation[],
    fallbackFocus?: AlertOptions["fallbackFocus"],
  ) => Promise<void>;
  everything: () => Promise<void>;
}

// Marks conversations as read, with the threads in them (specification 3.13). The counters go at once and come back if
// the server refuses it.
export function useMarkRead(space: Space): MarkRead {
  const texts = useMessages().markRead;
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const { mutate } = useMutation({
    mutationKey: markReadKey(spaceId),
    meta: { errorToast: texts.failed },
    // The server marks up to the last message when the request reaches it: one that waited, for the network or behind a
    // message in the scope `send:<conversationId>`, would also mark what came meanwhile. Offline it fails at once.
    networkMode: "always",
    mutationFn: async (conversationIds: Marked) => {
      for (const body of readAllCalls(conversationIds, LIMITS.readAllConversations)) {
        await api.POST(READ_ALL_PATH, { params: { path: { spaceId } }, body });
      }
    },
    onMutate: (conversationIds) => showAllRead(queryClient, spaceId, conversationIds),
    onError: (_error, _conversationIds, takeBack) => takeBack?.(),
    onSettled: () => reloadAllRead(queryClient, spaceId),
  });
  return {
    conversation: (conversation) => mutate([conversation.id]),
    section: async (name, conversations, fallbackFocus) => {
      const confirmed = await alert({
        title: texts.section.title({ name }),
        description: texts.section.text,
        confirm: texts.item,
        tone: "danger",
        fallbackFocus,
      });
      if (confirmed) {
        // Also those without anything unread: threads in them may have new replies.
        mutate(conversations.map((conversation) => conversation.id));
      }
    },
    everything: async () => {
      const confirmed = await alert({
        title: texts.space.title({ name: space.name }),
        description: texts.space.text,
        confirm: texts.allItem,
        tone: "danger",
      });
      if (confirmed) {
        mutate(null);
      }
    },
  };
}
