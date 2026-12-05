import { createFileRoute, redirect } from "@tanstack/react-router";
import { startConversation } from "@/lib/conversations";
import { accountQueries } from "@/lib/queries/account";
import { conversationQueries } from "@/lib/queries/conversations";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { readAccountValue } from "@/lib/storage";
import type { Conversation } from "@/types";

// Ein Space öffnet in der zuletzt geöffneten Konversation, sonst im Haupt-Channel; ohne beides bleibt die Mitgliederliste.
export const Route = createFileRoute("/_app/s/$slug/")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space === null || space.deletion != null) {
      // Der Rahmen des Space zeigt, dass es ihn nicht gibt oder dass er gelöscht ist.
      return;
    }
    let target: Conversation | null = null;
    try {
      const [account, conversations] = await Promise.all([
        context.queryClient.ensureQueryData(accountQueries.current()),
        context.queryClient.ensureQueryData(conversationQueries.list(space.id)),
      ]);
      target = startConversation(conversations.items, readAccountValue(account.id, `last-conversation:${space.id}`));
    } catch {
      // Ohne die Liste der Konversationen bleibt die Mitgliederliste; den Fehler zeigt die Seitenleiste, die sie auch braucht.
      target = null;
    }
    if (target === null) {
      throw redirect({ to: "/s/$slug/members", params, replace: true });
    }
    throw redirect({
      to: "/s/$slug/c/$conversationId",
      params: { slug: params.slug, conversationId: target.id },
      replace: true,
    });
  },
});
