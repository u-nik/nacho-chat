import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { ConversationFailed } from "@/components/conversation/conversation-failed";
import { ConversationPending } from "@/components/conversation/conversation-pending";
import { NewDirectDialog } from "@/components/direct/new-direct-dialog";
import { DirectsPanel } from "@/components/directs/directs-panel";
import { useDirectsView } from "@/components/directs/use-directs-view";
import { ContentPage } from "@/components/layout/content-page";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { useSpace } from "@/components/space/use-active-space";
import { Button } from "@/components/ui/button";
import { type DirectsView, directEntries, startDirect } from "@/lib/directs";
import { conversationQueries } from "@/lib/queries/conversations";
import { directQueries } from "@/lib/queries/directs";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import * as z from "@/lib/schema";
import { isInUse } from "@/lib/spaces";
import { readAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Whatever does not fit there counts as not given: then the view shows everything.
const searchSchema = z.object({
  unread: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/directs")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space)) {
      // The list shows its loading and error states itself; the loader only shortens the way to it.
      void context.queryClient.prefetchQuery(directQueries.list(space.id));
    }
  },
  component: Directs,
});

// The address of the list of all direct messages without a conversation beside it. In a narrow window it is a page of
// its own; where the list stands in the sidebar's place, it leads on to a conversation.
function Directs() {
  const space = useSpace();
  const wide = useWideLayout();
  const { view, setView } = useDirectsView();
  // null for a moment, on the way to another address.
  const shown = view ?? "all";
  return wide ? (
    <StartDirect key={space.id} space={space} view={shown} />
  ) : (
    <ListPage key={space.id} space={space} view={shown} onView={setView} />
  );
}

interface ListPageProps {
  space: Space;
  view: DirectsView;
  onView: (view: DirectsView) => void;
}

function ListPage({ space, view, onView }: ListPageProps) {
  const messages = useMessages();
  const texts = messages.directs;
  const [creating, setCreating] = useState(false);
  return (
    <ContentPage
      title={texts.title}
      description={texts.description}
      testId="directs"
      context={space.name}
      actions={
        <Button
          variant="ghost"
          size="icon"
          aria-label={messages.sidebar.newDirect}
          title={messages.sidebar.newDirect}
          onClick={() => setCreating(true)}
          data-testid="directs-new"
        >
          <Plus aria-hidden="true" />
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <DirectsPanel space={space} view={view} onView={onView} onShell={false} onNew={() => setCreating(true)} />
      </div>
      <NewDirectDialog space={space} open={creating} onOpenChange={setCreating} />
    </ContentPage>
  );
}

// Beside the list a conversation is open from the beginning: the direct message opened last, otherwise the first of the
// list. Its address takes the place of this one.
function StartDirect({ space, view }: { space: Space; view: DirectsView }) {
  const messages = useMessages();
  const texts = messages.directs;
  const account = useSignedInAccount();
  const conversations = useQuery(conversationQueries.list(space.id));
  const directs = useQuery(directQueries.list(space.id));
  const [lastOpenedId] = useState(() => readAccountValue(account.id, `last-direct:${space.id}`));
  if (conversations.data === undefined && conversations.isError) {
    return (
      <main className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ConversationFailed space={space} error={conversations.error} onRetry={() => void conversations.refetch()} />
      </main>
    );
  }
  if (conversations.data === undefined || directs.isPending) {
    return (
      <main className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ConversationPending space={space} />
      </main>
    );
  }
  // Without the list of the last messages (it says itself that it failed), the latest conversation comes first.
  const target = startDirect(directEntries(conversations.data.items, directs.data), lastOpenedId);
  return target === null ? (
    <ContentPage title={texts.title} description={texts.description} testId="directs" context={space.name}>
      <p className="text-muted">{messages.sidebar.noDirects}</p>
    </ContentPage>
  ) : (
    <Navigate
      to="/s/$slug/c/$conversationId"
      params={{ slug: space.slug, conversationId: target }}
      search={{ directs: view }}
      replace
    />
  );
}
