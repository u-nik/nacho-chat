import { createFileRoute, notFound, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useChannelActions } from "@/components/channel/use-channel-actions";
import { Composer } from "@/components/composer/composer";
import { ArchivedNotice } from "@/components/conversation/archived-notice";
import { ConversationFailed } from "@/components/conversation/conversation-failed";
import { ConversationHeader } from "@/components/conversation/conversation-header";
import { ConversationPending } from "@/components/conversation/conversation-pending";
import { JoinChannel } from "@/components/conversation/join-channel";
import { useConversation } from "@/components/conversation/use-conversation";
import { Area } from "@/components/layout/area";
import { HistoryPending } from "@/components/message/history-pending";
import { MessageHistory } from "@/components/message/message-history";
import { useSpace } from "@/components/space/use-active-space";
import { loadConversation } from "@/lib/queries/conversations";
import { writeAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Eine Konversation: Kopf, Verlauf und Eingabefeld. Die Unterrouten legen nur fest, wo der Verlauf öffnet.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId")({
  loader: async ({ context, params }) => {
    if ((await loadConversation(context.queryClient, params.slug, params.conversationId)) === "missing") {
      throw notFound();
    }
  },
  component: ConversationRoute,
});

function ConversationRoute() {
  const space = useSpace();
  const { conversationId } = Route.useParams();
  const { messageId } = useParams({ strict: false });
  return (
    <main
      className="flex min-w-0 flex-1 flex-col bg-surface"
      data-testid="conversation"
      data-conversation-id={conversationId}
    >
      {/* Der Schlüssel trennt die Konversationen: Bearbeitungsmodus, Leseposition und Fehler gehören nicht zur nächsten. Auch wer wartet oder scheitert, setzt den Titel des Fensters. */}
      <Area
        key={conversationId}
        pending={<ConversationPending space={space} />}
        fallback={(error, retry) => <ConversationFailed space={space} error={error} onRetry={retry} />}
      >
        <Content space={space} conversationId={conversationId} anchorId={messageId ?? null} />
      </Area>
      <Outlet />
    </main>
  );
}

interface ContentProps {
  space: Space;
  conversationId: string;
  anchorId: string | null;
}

function Content({ space, conversationId, anchorId }: ContentProps) {
  const messages = useMessages();
  const account = useSignedInAccount();
  const navigate = useNavigate();
  const actions = useChannelActions(space);
  const state = useConversation(space, conversationId, actions.departing);
  const member = state.status === "ready" && state.conversation.membership !== null;
  const gone = state.status === "gone";

  useEffect(() => {
    if (member) {
      writeAccountValue(account.id, `last-conversation:${space.id}`, conversationId);
    }
  }, [member, account.id, space.id, conversationId]);

  // Die offene Konversation gibt es für die Person nicht mehr: zurück zur Übersicht des Space, mit einem Wort dazu.
  useEffect(() => {
    if (gone) {
      toast.info(messages.conversation.gone, { testId: "toast-conversation-gone" });
      void navigate({ to: "/s/$slug", params: { slug: space.slug }, replace: true });
    }
  }, [gone, messages, navigate, space.slug]);

  if (state.status !== "ready") {
    return <ConversationPending space={space} />;
  }
  const { conversation } = state;
  if (conversation.membership === null) {
    return (
      <>
        <ConversationHeader space={space} conversation={conversation} actions={actions} />
        <JoinChannel space={space} conversation={conversation} />
      </>
    );
  }
  return (
    <>
      <ConversationHeader space={space} conversation={conversation} actions={actions} />
      {/* Ein anderer Permalink öffnet den Verlauf neu an seiner Nachricht. */}
      <Area key={anchorId} pending={<HistoryPending />}>
        <MessageHistory space={space} conversation={conversation} anchorId={anchorId} />
      </Area>
      <Area>
        {conversation.archivedAt !== null ? <ArchivedNotice /> : <Composer space={space} conversation={conversation} />}
      </Area>
    </>
  );
}
