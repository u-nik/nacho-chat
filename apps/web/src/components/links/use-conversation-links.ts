import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { expectedLinks, type LinkChange } from "@/lib/conversation-links";
import { hasComposer } from "@/lib/posting";
import { reportMutationError } from "@/lib/queries/client";
import { conversationLinkKeys, conversationLinkQueries } from "@/lib/queries/conversation-links";
import { useMessages } from "@/messages";
import type { Conversation, ConversationLink, ConversationLinkList, Space } from "@/types";

const LINK_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/links/{linkId}" satisfies keyof paths;
const POSITION_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/links/{linkId}/position" satisfies keyof paths;

export interface ConversationLinks {
  // Empty while they load, and where the server does not know them yet (a pod of the previous release).
  links: readonly ConversationLink[];
  // Loading failed, other than at an older server.
  failed: boolean;
  retry: () => void;
  // Whether the person may change them: whoever may post in the conversation, not in an archived channel.
  writable: boolean;
  // Whether there is no room for another one.
  full: boolean;
}

// The links below a conversation's header, for its members (specification 3.33).
export function useConversationLinks(space: Space, conversation: Conversation): ConversationLinks {
  const member = conversation.membership !== null;
  const list = useQuery({ ...conversationLinkQueries.list(space.id, conversation.id), enabled: member });
  const links = member ? (list.data?.items ?? []) : [];
  return {
    links,
    failed: member && list.isError && list.data === undefined,
    retry: () => void list.refetch(),
    writable: hasComposer(conversation, false) && list.data != null,
    full: links.length >= LIMITS.linksPerConversation,
  };
}

interface LinkActions {
  move: (link: ConversationLink, position: number) => void;
  remove: (link: ConversationLink) => void;
}

// Moving and removing a link shows at once and goes back if the server refuses it; the event about it brings everybody
// else in the conversation along.
export function useLinkActions(space: Space, conversation: Conversation): LinkActions {
  const texts = useMessages().conversationLinks;
  const queryClient = useQueryClient();
  const key = conversationLinkKeys.list(space.id, conversation.id);
  const mutationKey = [...key, "change"];
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: async (change: LinkChange) => {
      const path = { spaceId: space.id, conversationId: conversation.id, linkId: change.linkId };
      if (change.kind === "move") {
        await api.PUT(POSITION_PATH, { params: { path }, body: { position: change.position } });
      } else {
        await api.DELETE(LINK_PATH, { params: { path } });
      }
    },
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const before = queryClient.getQueryData<ConversationLinkList | null>(key);
      if (before !== undefined && before !== null) {
        queryClient.setQueryData<ConversationLinkList>(key, expectedLinks(before, change));
      }
      return { before };
    },
    onError: async (error, change, context) => {
      if (change.kind === "remove" && hasErrorCode(error, "not_found")) {
        // Somebody else removed it a moment earlier, unless it is still there: a pod of the previous release does not
        // know the route.
        const list = await queryClient
          .fetchQuery({ ...conversationLinkQueries.list(space.id, conversation.id), staleTime: 0 })
          .catch(() => null);
        if (list?.items.some((link) => link.id === change.linkId) === false) {
          return;
        }
      }
      if (context?.before !== undefined) {
        queryClient.setQueryData(key, context.before);
      }
      reportMutationError(change.kind === "move" ? texts.moveFailed : texts.removeFailed, error);
    },
    onSettled: () => {
      // The last of several quick changes loads what the server holds; the earlier ones would only flicker.
      if (queryClient.isMutating({ mutationKey }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
      }
    },
  });
  return {
    move: (link, position) => mutate({ kind: "move", linkId: link.id, position }),
    remove: (link) => mutate({ kind: "remove", linkId: link.id }),
  };
}
