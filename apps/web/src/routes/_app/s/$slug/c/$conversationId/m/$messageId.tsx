import { createFileRoute, notFound } from "@tanstack/react-router";
import { loadConversation } from "@/lib/queries/conversations";
import { preloadHistory } from "@/lib/queries/messages";

// Der Permalink einer Nachricht: dieselbe Ansicht, an dieser Nachricht geöffnet. Gibt es die Nachricht nicht, gibt es die Adresse nicht.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId/m/$messageId")({
  loader: async ({ context, params }) => {
    const loaded = await loadConversation(context.queryClient, params.slug, params.conversationId);
    if (loaded === null || loaded === "missing") {
      return;
    }
    if (!(await preloadHistory(context.queryClient, loaded.space.id, loaded.conversation, params.messageId))) {
      throw notFound();
    }
  },
});
