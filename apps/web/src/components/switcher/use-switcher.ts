import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo } from "react";
import { SWITCHER_GROUP_MAX } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { requestComposerFocus } from "@/lib/composer-focus";
import { conversationName } from "@/lib/conversations";
import { seesWholeSpace } from "@/lib/permissions";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberKeys, memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { adoptConversation } from "@/lib/queries/sync";
import { spaceBySlug } from "@/lib/spaces";
import { type SwitcherGroups, type SwitcherItem, switcherGroups } from "@/lib/switcher";
import { useSettled } from "@/lib/use-settled";
import { useLocale, useMessages } from "@/messages";

interface Switcher {
  groups: SwitcherGroups;
  pick: (item: SwitcherItem) => void;
  // The direct message with a chosen person is being created right now.
  busy: boolean;
  // The server is still searching for people and channels matching what was typed.
  searching: boolean;
  // What this search failed on: whatever is shown is then not everything.
  error: unknown;
}

// The quick switcher's targets for what is typed, and the way there. The cache knows the person's conversations and
// Spaces; the server searches people and further channels in the Space shown, once the typing rests. Of what it found
// before, only what still matches what is typed stays (`switcherGroups`). Outside a Space, the Spaces remain.
export function useSwitcher(query: string, onDone: () => void): Switcher {
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const slug = useParams({ strict: false, select: (params) => params.slug });
  const spaces = useQuery(spaceQueries.list()).data?.items;
  const space = slug === undefined || spaces === undefined ? null : spaceBySlug(spaces, slug);
  // Without a Space there is nothing to ask: the queries are paused, and their ID is empty then.
  const spaceId = space?.id ?? "";
  const wanted = query.trim();
  const searching = space !== null && wanted !== "";
  const asked = useSettled(wanted);
  // The typing has not rested yet: the server has not been asked for what is typed.
  const waiting = asked !== wanted;

  // Read only: the sidebar holds the list of the person's conversations.
  const own = useQuery({ ...conversationQueries.list(spaceId), enabled: false }).data?.items;
  const memberSearch = useQuery({
    ...memberQueries.search(spaceId, asked),
    enabled: space !== null && asked !== "",
    // While typing continues, the previous matches stay until the new ones are there.
    placeholderData: keepPreviousData,
  });
  // A guest has no directory of channels: the server would list their own, which the person's list holds already.
  const browses = space !== null && seesWholeSpace(space.membership.role);
  const browsing = searching && browses;
  const channelSearch = useInfiniteQuery({
    ...conversationQueries.channels(spaceId, asked),
    enabled: space !== null && asked !== "" && browses,
    placeholderData: keepPreviousData,
  });
  const members = memberSearch.data?.items;
  const channels = channelSearch.data?.pages[0]?.items;

  const ownMemberId = space?.membership.memberId ?? null;
  const deletedAccount = messages.members.deletedAccount;
  const ownName = messages.conversation.own.name;
  const groups = useMemo(
    () =>
      switcherGroups(
        {
          conversations: space === null ? [] : (own ?? []),
          nameOf: (conversation) => conversationName(conversation, ownMemberId ?? "", locale, deletedAccount, ownName),
          channels: browsing ? (channels ?? []) : [],
          members: searching ? (members ?? []) : [],
          spaces: spaces ?? [],
          activeSpaceId: space?.id ?? null,
          ownMemberId,
        },
        wanted,
        locale,
        SWITCHER_GROUP_MAX,
      ),
    [space, own, channels, members, spaces, searching, browsing, ownMemberId, wanted, locale, deletedAccount, ownName],
  );

  const open = async (spaceSlug: string, conversationId: string) => {
    requestComposerFocus(conversationId);
    await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: spaceSlug, conversationId } });
    onDone();
  };

  const direct = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    meta: { errorToast: messages.switcher.directFailed },
    // The conversation's view looks for it in the person's list: the response carries it, even if nobody wants to go
    // there anymore.
    onSuccess: (conversation, variables) => adoptConversation(queryClient, variables.params.path.spaceId, conversation),
    // Usually the person is no longer active by now: the search then shows the server's state.
    onError: (_error, variables) =>
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(variables.params.path.spaceId) }),
  });

  return {
    groups,
    busy: direct.isPending,
    searching: searching && (waiting || memberSearch.isFetching || (browses && channelSearch.isFetching)),
    error: searching ? (memberSearch.error ?? (browses ? channelSearch.error : null)) : null,
    pick: (item) => {
      if (item.kind === "space") {
        // The Space's route decides in which conversation the Space opens; keyboard work continues there.
        requestComposerFocus(null);
        void navigate({ to: "/s/$slug", params: { slug: item.slug } }).then(onDone);
      } else if (space === null || direct.isPending) {
        return;
      } else if (item.kind === "member") {
        const { slug: spaceSlug } = space;
        direct.mutate(
          { params: { path: { spaceId: space.id } }, body: { memberIds: [item.id] } },
          // The switch happens only while the quick switcher is open: whoever has closed it in the meantime stays where
          // they are.
          { onSuccess: (conversation) => void open(spaceSlug, conversation.id) },
        );
      } else {
        void open(space.slug, item.id);
      }
    },
  };
}
