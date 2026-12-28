import { useHotkey } from "@tanstack/react-hotkeys";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { useMarkRead } from "@/components/conversation/use-mark-read";
import { useDirectsWay } from "@/components/directs/use-directs-way";
import { useSpaceUnread } from "@/components/space/use-space-unread";
import { HOTKEYS } from "@/constants/hotkeys";
import { groupChannels, sidebarOrder } from "@/lib/channel-groups";
import { requestComposerFocus } from "@/lib/composer-focus";
import { conversationSections, neighbourConversation } from "@/lib/conversations";
import { directsInView, requestDirectsFocus } from "@/lib/directs-in-view";
import { channelGroupQueries } from "@/lib/queries/channel-groups";
import { conversationQueries } from "@/lib/queries/conversations";
import { focusSearchField } from "@/lib/search-focus";
import { useLocale } from "@/messages";
import type { Space } from "@/types";

// The keyboard shortcuts that move through the sidebar: to the previous and next conversation as it is shown, past the
// conversations of a collapsed group or section, optionally only to those with unread messages, which reaches into
// collapsed ones as well (specification 3.24); while the list of all direct messages is in view, through that instead.
// Others lead to the threads, to that list and to the search; and one marks everything in the Space as read, if anything
// is unread. Bound by the Space's frame, not by the sidebar: in a narrow window the sidebar is
// mounted only while the drawer is open. Without the list, the conversations stay where they are; the sidebar shows its
// error.
export function useConversationHotkeys(space: Space): void {
  const locale = useLocale();
  const nameOf = useConversationName(space);
  const { data } = useQuery(conversationQueries.list(space.id));
  const sections = conversationSections(data?.items ?? [], nameOf, locale);
  const list = useQuery(channelGroupQueries.list(space.id, space.membership.memberId)).data;
  const grouped = groupChannels(list?.items ?? [], sections.channels);
  const navigate = useNavigate();
  const currentId = useParams({ strict: false, select: (params) => params.conversationId ?? null });
  const go = (step: 1 | -1, unreadOnly: boolean) => {
    const directs = directsInView();
    const ordered =
      directs === null
        ? sidebarOrder(sections.favorites, grouped, sections.directs, currentId, unreadOnly, list?.sections)
        : // That list holds every direct message, also the ones the sidebar shows in "Favorites".
          directs.ids().flatMap((id) => data?.items.find((conversation) => conversation.id === id) ?? []);
    const target = neighbourConversation(ordered, currentId, step, unreadOnly);
    if (target !== null) {
      requestComposerFocus(target.id);
      void navigate({
        to: "/s/$slug/c/$conversationId",
        params: { slug: space.slug, conversationId: target.id },
        search: directs === null ? {} : { directs: directs.view },
      });
    }
  };
  useHotkey(HOTKEYS["conversation.previous"], () => go(-1, false));
  useHotkey(HOTKEYS["conversation.next"], () => go(1, false));
  useHotkey(HOTKEYS["conversation.previousUnread"], () => go(-1, true));
  useHotkey(HOTKEYS["conversation.nextUnread"], () => go(1, true));
  const unread = useSpaceUnread(space);
  const markRead = useMarkRead(space);
  useHotkey(HOTKEYS["space.markRead"], () => {
    if (unread) {
      void markRead.everything();
    }
  });
  useHotkey(HOTKEYS["threads.open"], () => void navigate({ to: "/s/$slug/threads", params: { slug: space.slug } }));
  const directsWay = useDirectsWay(space);
  // In the open list the shortcut leads into its search field.
  useHotkey(HOTKEYS["directs.open"], () => {
    const directs = directsInView();
    if (directs !== null) {
      directs.focusSearch();
    } else {
      requestDirectsFocus("search");
      void navigate(directsWay);
    }
  });
  // In the open search the shortcut leads into the search field; query and filters stay.
  useHotkey(HOTKEYS["search.open"], () => {
    if (!focusSearchField()) {
      void navigate({ to: "/s/$slug/search", params: { slug: space.slug } });
    }
  });
}
