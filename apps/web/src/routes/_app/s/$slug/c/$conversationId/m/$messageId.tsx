import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { keptDirects } from "@/lib/directs";
import { loadConversation } from "@/lib/queries/conversations";
import { linkedThreadRoot, preloadHistory } from "@/lib/queries/messages";

// A message's permalink: the same view, opened at this message. If the message does not exist, the URL does not exist.
// A reply's permalink leads to the root message, with the thread next to it opened at the reply; one that was also sent
// to the conversation is in the history itself.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId/m/$messageId")({
  loader: async ({ context, params, location }) => {
    const loaded = await loadConversation(context.queryClient, params.slug, params.conversationId);
    if (loaded === null || loaded === "missing") {
      return;
    }
    const rootId = await linkedThreadRoot(context.queryClient, loaded.space.id, loaded.conversation, params.messageId);
    if (rootId !== null) {
      throw redirect({
        to: "/s/$slug/c/$conversationId/m/$messageId",
        params: { slug: params.slug, conversationId: params.conversationId, messageId: rootId },
        search: { ...keptDirects(location.search), thread: rootId, reply: params.messageId },
        replace: true,
      });
    }
    if (!(await preloadHistory(context.queryClient, loaded.space.id, loaded.conversation, params.messageId))) {
      throw notFound();
    }
  },
});
