import { createFileRoute, notFound, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect } from "react";
import { toast } from "sonner";
import { useChannelActions } from "@/components/channel/use-channel-actions";
import { Composer } from "@/components/composer/composer";
import { ArchivedNotice } from "@/components/conversation/archived-notice";
import { ConversationFailed } from "@/components/conversation/conversation-failed";
import { ConversationHeader } from "@/components/conversation/conversation-header";
import { ConversationPending } from "@/components/conversation/conversation-pending";
import { JoinChannel } from "@/components/conversation/join-channel";
import { useConversation } from "@/components/conversation/use-conversation";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { useLastConversation } from "@/components/conversation/use-last-conversation";
import { Area } from "@/components/layout/area";
import { usePageTitle } from "@/components/layout/use-page-title";
import { usePanelLayout } from "@/components/layout/use-panel-layout";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { HistoryPending } from "@/components/message/history-pending";
import { MessageHistory } from "@/components/message/message-history";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadPanel } from "@/components/thread/thread-panel";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { loadConversation } from "@/lib/queries/conversations";
import { useFocusSignal } from "@/lib/realtime/use-typing";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";

// Der offene Thread steht in der Adresse: Er übersteht Neuladen und lässt sich teilen. `reply` ist die Antwort darin, an der er öffnet. Was dort keine Kennung ist, gilt als nicht angegeben.
const searchSchema = z.object({
  thread: z.uuid().optional().catch(undefined),
  reply: z.uuid().optional().catch(undefined),
});

// Eine Konversation: Kopf, Verlauf und Eingabefeld, rechts daneben bei Bedarf ein Thread. Die Unterrouten legen nur fest, wo der Verlauf öffnet.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    if ((await loadConversation(context.queryClient, params.slug, params.conversationId)) === "missing") {
      throw notFound();
    }
  },
  component: ConversationRoute,
});

const WITH_THREAD = ["conversation-column", "thread-column"];
const WITHOUT_THREAD = ["conversation-column"];

function ConversationRoute() {
  const messages = useMessages();
  const space = useSpace();
  const { conversationId } = Route.useParams();
  const { thread, reply } = Route.useSearch();
  const { messageId } = useParams({ strict: false });
  const navigate = Route.useNavigate();
  const wide = useWideLayout();
  const layout = usePanelLayout("conversation", thread === undefined ? WITHOUT_THREAD : WITH_THREAD);
  // Auch der Thread daneben gehört zur Konversation, die vorn steht. Wer ihr nicht angehört, hört nichts: Das entscheidet der Server.
  useFocusSignal(space.id, conversationId);

  // Der Thread kommt und geht, die Adresse darunter bleibt: Auf einem Permalink fiele sonst die verlinkte Nachricht weg, und der Verlauf öffnete neu an anderer Stelle.
  const showThread = useCallback(
    (search: { thread?: string }) =>
      messageId === undefined
        ? navigate({ search })
        : navigate({ to: "/s/$slug/c/$conversationId/m/$messageId", params: (now) => ({ ...now, messageId }), search }),
    [navigate, messageId],
  );
  const openThread = useCallback((message: Message) => void showThread({ thread: message.id }), [showThread]);
  const closeThread = () => void showThread({});

  const conversation = (
    <main
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
      data-testid="conversation"
      data-conversation-id={conversationId}
    >
      {/* Der Schlüssel trennt die Konversationen: Bearbeitungsmodus, Leseposition und Fehler gehören nicht zur nächsten. Auch wer wartet oder scheitert, setzt den Titel des Fensters. */}
      <Area
        key={conversationId}
        pending={<ConversationPending space={space} />}
        fallback={(error, retry) => <ConversationFailed space={space} error={error} onRetry={retry} />}
      >
        <Content space={space} conversationId={conversationId} anchorId={messageId ?? null} onOpenThread={openThread} />
      </Area>
      <Outlet />
    </main>
  );
  const threadPanel = thread !== undefined && (
    <ThreadPanel
      space={space}
      conversationId={conversationId}
      rootId={thread}
      anchorId={reply ?? null}
      onClose={closeThread}
    />
  );

  if (!wide) {
    // In einem schmalen Fenster steht der Thread statt der Konversation.
    return thread === undefined ? (
      conversation
    ) : (
      <Area
        key={conversationId}
        pending={<ConversationPending space={space} />}
        fallback={(error, retry) => <ConversationFailed space={space} error={error} onRetry={retry} />}
      >
        <NarrowThread space={space} conversationId={conversationId} conversation={conversation}>
          {threadPanel}
        </NarrowThread>
      </Area>
    );
  }
  return (
    <ResizablePanelGroup
      id="conversation-columns"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel id="conversation-column" minSize="30%" className="flex min-w-0" style={{ overflow: "hidden" }}>
        {conversation}
      </ResizablePanel>
      {thread !== undefined && (
        <>
          <ResizableHandle aria-label={messages.thread.resize} data-testid="thread-resize" />
          <ResizablePanel
            id="thread-column"
            defaultSize={400}
            minSize={320}
            maxSize="60%"
            groupResizeBehavior="preserve-pixel-size"
            className="flex min-w-0"
            style={{ overflow: "hidden" }}
          >
            {threadPanel}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}

interface NarrowThreadProps {
  space: Space;
  conversationId: string;
  // Die Ansicht der Konversation, an deren Stelle der Thread steht.
  conversation: ReactNode;
  children: ReactNode;
}

// Der Thread allein in einem schmalen Fenster. Wer der Konversation nicht angehört oder sie verloren hat, liest ihre Threads nicht und sieht stattdessen sie: Sie sagt, warum, und führt weiter.
function NarrowThread({ space, conversationId, conversation, children }: NarrowThreadProps) {
  const state = useConversation(space, conversationId, false);
  if (state.status !== "ready" || state.conversation.membership === null) {
    return conversation;
  }
  return (
    <ThreadAlone space={space} conversation={state.conversation}>
      {children}
    </ThreadAlone>
  );
}

// Was die Ansicht der Konversation nebenbei tut, tut für den Thread ohne sie diese Stelle: den Titel des Fensters setzen und die Konversation als zuletzt geöffnet merken.
function ThreadAlone({
  space,
  conversation,
  children,
}: {
  space: Space;
  conversation: Conversation;
  children: ReactNode;
}) {
  const messages = useMessages();
  const name = useConversationName(space)(conversation);
  usePageTitle(messages.thread.label(name), space.name);
  useLastConversation(space.id, conversation.id, true);
  return children;
}

interface ContentProps {
  space: Space;
  conversationId: string;
  anchorId: string | null;
  onOpenThread: (message: Message) => void;
}

function Content({ space, conversationId, anchorId, onOpenThread }: ContentProps) {
  const messages = useMessages();
  const navigate = useNavigate();
  const actions = useChannelActions(space);
  const state = useConversation(space, conversationId, actions.departing);
  const member = state.status === "ready" && state.conversation.membership !== null;
  const gone = state.status === "gone";
  useLastConversation(space.id, conversationId, member);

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
        <MessageHistory space={space} conversation={conversation} anchorId={anchorId} onOpenThread={onOpenThread} />
      </Area>
      <Area>
        {conversation.archivedAt !== null ? <ArchivedNotice /> : <Composer space={space} conversation={conversation} />}
      </Area>
    </>
  );
}
