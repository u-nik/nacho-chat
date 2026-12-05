import { createFileRoute } from "@tanstack/react-router";
import { loadConversation } from "@/lib/queries/conversations";
import { preloadHistory } from "@/lib/queries/messages";

// Die Konversation ohne Permalink: Der Verlauf öffnet an der ersten ungelesenen Nachricht, sonst am Ende.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId/")({
  loader: async ({ context, params }) => {
    const loaded = await loadConversation(context.queryClient, params.slug, params.conversationId);
    if (loaded !== null && loaded !== "missing") {
      await preloadHistory(context.queryClient, loaded.space.id, loaded.conversation, null);
    }
  },
});
