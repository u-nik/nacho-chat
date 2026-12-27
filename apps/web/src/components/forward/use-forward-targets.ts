import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { SWITCHER_GROUP_MAX } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { hasComposer } from "@/lib/posting";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberKeys, memberQueries } from "@/lib/queries/members";
import { adoptConversation } from "@/lib/queries/sync";
import { type SwitcherItem, switcherGroups } from "@/lib/switcher";
import { useSettled } from "@/lib/use-settled";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface ForwardTargets {
  conversations: SwitcherItem[];
  people: SwitcherItem[];
  pick: (item: SwitcherItem) => void;
  // The direct message with a chosen person is being opened right now.
  busy: boolean;
  searching: boolean;
  // What the search for people failed on: whatever is shown is then not everything.
  error: unknown;
}

// Where a message can go, for what is typed: the person's own conversations in which they may post and, as in the quick
// switcher, the members the server finds. A person's direct message opens as soon as they are chosen.
export function useForwardTargets(
  space: Space,
  query: string,
  onPick: (conversation: Conversation) => void,
): ForwardTargets {
  const messages = useMessages();
  const locale = useLocale();
  const queryClient = useQueryClient();
  const nameOf = useConversationName(space);
  const ownMemberId = space.membership.memberId;
  const wanted = query.trim();
  const asked = useSettled(wanted);
  // Read only: the sidebar holds the list of the person's conversations.
  const own = useQuery({ ...conversationQueries.list(space.id), enabled: false }).data?.items;
  const writable = useMemo(() => (own ?? []).filter((conversation) => hasComposer(conversation, false)), [own]);
  const search = useQuery({
    ...memberQueries.search(space.id, asked),
    enabled: asked !== "",
    // While typing continues, the previous matches stay until the new ones are there.
    placeholderData: keepPreviousData,
  });
  const { conversations, people } = switcherGroups(
    {
      conversations: writable,
      nameOf,
      channels: [],
      members: search.data?.items ?? [],
      spaces: [],
      activeSpaceId: space.id,
      ownMemberId,
    },
    wanted,
    locale,
    SWITCHER_GROUP_MAX,
  );

  const direct = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    meta: { errorToast: messages.forward.target.directFailed },
    onSuccess: (conversation, variables) => adoptConversation(queryClient, variables.params.path.spaceId, conversation),
    // Usually the person is no longer active by now: the search then shows the server's state.
    onError: (_error, variables) =>
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(variables.params.path.spaceId) }),
  });

  return {
    conversations,
    people,
    busy: direct.isPending,
    searching: wanted !== "" && (asked !== wanted || search.isFetching),
    error: wanted === "" ? null : search.error,
    pick: (item) => {
      if (direct.isPending) {
        return;
      }
      if (item.kind === "member") {
        direct.mutate(
          { params: { path: { spaceId: space.id } }, body: { memberIds: [item.id] } },
          { onSuccess: onPick },
        );
        return;
      }
      const conversation = writable.find((entry) => entry.id === item.id);
      if (conversation !== undefined) {
        onPick(conversation);
      }
    },
  };
}
