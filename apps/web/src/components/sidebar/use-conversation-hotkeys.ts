import { useHotkey } from "@tanstack/react-hotkeys";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { HOTKEYS } from "@/constants/hotkeys";
import { requestComposerFocus } from "@/lib/composer-focus";
import { conversationSections, neighbourConversation } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { focusSearchField } from "@/lib/search-focus";
import { useLocale } from "@/messages";
import type { Space } from "@/types";

// The keyboard shortcuts that move through the sidebar: to the previous and next conversation in its order, optionally
// only to those with unread messages, to the threads and to the search. Bound by the Space's frame, not by the sidebar:
// in a narrow window the sidebar is mounted only while the drawer is open. Without the list, the conversations stay
// where they are; the sidebar shows its error.
export function useConversationHotkeys(space: Space): void {
  const locale = useLocale();
  const nameOf = useConversationName(space);
  const { data } = useQuery(conversationQueries.list(space.id));
  const sections = conversationSections(data?.items ?? [], nameOf, locale);
  const ordered = [...sections.channels, ...sections.directs];
  const navigate = useNavigate();
  const currentId = useParams({ strict: false, select: (params) => params.conversationId ?? null });
  const go = (step: 1 | -1, unreadOnly: boolean) => {
    const target = neighbourConversation(ordered, currentId, step, unreadOnly);
    if (target !== null) {
      requestComposerFocus(target.id);
      void navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId: target.id } });
    }
  };
  useHotkey(HOTKEYS["conversation.previous"], () => go(-1, false));
  useHotkey(HOTKEYS["conversation.next"], () => go(1, false));
  useHotkey(HOTKEYS["conversation.previousUnread"], () => go(-1, true));
  useHotkey(HOTKEYS["conversation.nextUnread"], () => go(1, true));
  useHotkey(HOTKEYS["threads.open"], () => void navigate({ to: "/s/$slug/threads", params: { slug: space.slug } }));
  // In the open search the shortcut leads into the search field; query and filters stay.
  useHotkey(HOTKEYS["search.open"], () => {
    if (!focusSearchField()) {
      void navigate({ to: "/s/$slug/search", params: { slug: space.slug } });
    }
  });
}
