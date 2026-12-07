import { createFileRoute } from "@tanstack/react-router";
import { loadConversation } from "@/lib/queries/conversations";
import { preloadHistory } from "@/lib/queries/messages";

// The conversation without a permalink: the history opens at the first unread message, otherwise at the end.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId/")({
  loader: async ({ context, params }) => {
    const loaded = await loadConversation(context.queryClient, params.slug, params.conversationId);
    if (loaded !== null && loaded !== "missing") {
      await preloadHistory(context.queryClient, loaded.space.id, loaded.conversation, null);
    }
  },
});
