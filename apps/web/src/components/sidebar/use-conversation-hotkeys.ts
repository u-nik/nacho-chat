import { useHotkey } from "@tanstack/react-hotkeys";
import { useNavigate, useParams } from "@tanstack/react-router";
import { HOTKEYS } from "@/constants/hotkeys";
import { requestComposerFocus } from "@/lib/composer-focus";
import { neighbourConversation } from "@/lib/conversations";
import type { Conversation, Space } from "@/types";

// Die Tastenkürzel, die durch die Seitenleiste gehen: zur vorigen und nächsten Konversation in ihrer Reihenfolge, wahlweise nur zu denen mit Ungelesenem, zu den Threads und zur Suche.
export function useConversationHotkeys(space: Space, ordered: readonly Conversation[]): void {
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
  useHotkey(HOTKEYS["search.open"], () => void navigate({ to: "/s/$slug/search", params: { slug: space.slug } }));
}
