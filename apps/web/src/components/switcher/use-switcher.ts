import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo } from "react";
import { SWITCHER_GROUP_MAX } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { requestComposerFocus } from "@/lib/composer-focus";
import { conversationName } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { adoptConversation } from "@/lib/queries/sync";
import { spaceBySlug } from "@/lib/spaces";
import { type SwitcherGroups, type SwitcherItem, switcherGroups } from "@/lib/switcher";
import { useLocale, useMessages } from "@/messages";

interface Switcher {
  groups: SwitcherGroups;
  pick: (item: SwitcherItem) => void;
  // Die Direktnachricht mit einer gewählten Person entsteht gerade.
  busy: boolean;
}

// Die Ziele des Schnellwechslers zu dem, was getippt ist, und der Weg dorthin. Eigene Konversationen und Spaces kennt der Cache; Personen und weitere Channels sucht der Server im gezeigten Space. Außerhalb eines Space bleiben die Spaces.
export function useSwitcher(query: string, onDone: () => void): Switcher {
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const slug = useParams({ strict: false, select: (params) => params.slug });
  const spaces = useQuery(spaceQueries.list()).data?.items;
  const space = slug === undefined || spaces === undefined ? null : spaceBySlug(spaces, slug);
  // Ohne Space gibt es nichts zu fragen: Die Abfragen ruhen, ihre Kennung ist dann leer.
  const spaceId = space?.id ?? "";
  const wanted = query.trim();
  const searching = space !== null && wanted !== "";

  // Nur lesen: Die Liste der eigenen Konversationen hält die Seitenleiste.
  const own = useQuery({ ...conversationQueries.list(spaceId), enabled: false }).data?.items;
  const members = useQuery({
    ...memberQueries.search(spaceId, wanted),
    enabled: searching,
    // Beim Weitertippen bleiben die bisherigen Treffer stehen, bis die neuen da sind.
    placeholderData: keepPreviousData,
  }).data?.items;
  const channels = useInfiniteQuery({
    ...conversationQueries.channels(spaceId, wanted),
    enabled: searching,
    placeholderData: keepPreviousData,
  }).data?.pages[0]?.items;

  const ownMemberId = space?.membership.memberId ?? null;
  const deletedAccount = messages.members.deletedAccount;
  const groups = useMemo(
    () =>
      switcherGroups(
        {
          conversations: space === null ? [] : (own ?? []),
          nameOf: (conversation) => conversationName(conversation, ownMemberId ?? "", locale, deletedAccount),
          channels: searching ? (channels ?? []) : [],
          members: searching ? (members ?? []) : [],
          spaces: spaces ?? [],
          activeSpaceId: space?.id ?? null,
          ownMemberId,
        },
        wanted,
        locale,
        SWITCHER_GROUP_MAX,
      ),
    [space, own, channels, members, spaces, searching, ownMemberId, wanted, locale, deletedAccount],
  );

  const open = async (spaceSlug: string, conversationId: string) => {
    requestComposerFocus(conversationId);
    await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: spaceSlug, conversationId } });
    onDone();
  };

  const direct = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    meta: { errorToast: messages.switcher.directFailed },
    onSuccess: (conversation, variables) => {
      const target = spaces?.find((entry) => entry.id === variables.params.path.spaceId);
      if (target !== undefined) {
        // Die Ansicht der Unterhaltung sucht sie in der eigenen Liste: Die Antwort trägt sie.
        adoptConversation(queryClient, target.id, conversation);
        void open(target.slug, conversation.id);
      }
    },
  });

  return {
    groups,
    busy: direct.isPending,
    pick: (item) => {
      if (item.kind === "space") {
        void navigate({ to: "/s/$slug", params: { slug: item.slug } }).then(onDone);
      } else if (space === null || direct.isPending) {
        return;
      } else if (item.kind === "member") {
        direct.mutate({ params: { path: { spaceId: space.id } }, body: { memberIds: [item.id] } });
      } else {
        void open(space.slug, item.id);
      }
    },
  };
}
