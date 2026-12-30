import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { startConversation } from "@/lib/conversations";
import { seesWholeSpace } from "@/lib/permissions";
import { accountQueries } from "@/lib/queries/account";
import { conversationQueries } from "@/lib/queries/conversations";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { readAccountValue } from "@/lib/storage";
import type { Conversation } from "@/types";

// A Space opens in the last opened conversation, otherwise in the main channel, for a guest in their first channel;
// without any of them, the member list remains.
export const Route = createFileRoute("/_app/s/$slug/")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space === null || !isInUse(space)) {
      // The Space's frame shows that it does not exist, or that it is deleted or suspended.
      return;
    }
    let target: Conversation | null = null;
    try {
      const [account, conversations] = await Promise.all([
        context.queryClient.ensureQueryData(accountQueries.current()),
        context.queryClient.ensureQueryData(conversationQueries.list(space.id)),
      ]);
      target = startConversation(
        conversations.items,
        readAccountValue(account.id, `last-conversation:${space.id}`),
        !seesWholeSpace(space.membership.role),
      );
    } catch {
      // Without the list of conversations the member list remains; the sidebar, which needs the list too, shows the
      // error.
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
  component: OpenedAgain,
});

// Shown only where the Space was closed when the page opened, and can be used now: the loader then says where it leads.
function OpenedAgain() {
  const router = useRouter();
  useEffect(() => {
    void router.invalidate();
  }, [router]);
  return null;
}
