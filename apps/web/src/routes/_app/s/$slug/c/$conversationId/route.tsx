import { createFileRoute, notFound, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useState } from "react";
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

// The open thread is in the URL: it survives a reload and can be shared. `reply` is the reply in it at which it opens.
// Whatever is not an ID there counts as not given.
const searchSchema = z.object({
  thread: z.uuid().optional().catch(undefined),
  reply: z.uuid().optional().catch(undefined),
});

// A conversation: header, history and composer, with a thread to the right when needed. The subroutes only determine
// where the history opens.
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
  // The thread next to it also belongs to the conversation in front. Whoever does not belong to it hears nothing: the
  // server decides that.
  useFocusSignal(space.id, conversationId);

  // The thread comes and goes, the URL below it stays: on a permalink the linked message would otherwise be dropped,
  // and the history would reopen at another spot.
  const showThread = useCallback(
    (search: { thread?: string }) =>
      messageId === undefined
        ? navigate({ search })
        : navigate({ to: "/s/$slug/c/$conversationId/m/$messageId", params: (now) => ({ ...now, messageId }), search }),
    [navigate, messageId],
  );
  const openThread = useCallback((message: Message) => void showThread({ thread: message.id }), [showThread]);
  const closeThread = () => void showThread({});
  // Whether the person is reading the open thread at its end: the history then does not mark its message as having
  // new replies for the moment until the read state is reported.
  const [readingThread, setReadingThread] = useState(false);
  const readThreadId = readingThread && thread !== undefined ? thread : null;

  const conversation = (
    <main
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
      data-testid="conversation"
      data-conversation-id={conversationId}
    >
      {/* The key separates the conversations: editing mode, reading position and errors do not belong to the next one.
          Waiting and failing views also set the window title. */}
      <Area
        key={conversationId}
        pending={<ConversationPending space={space} />}
        fallback={(error, retry) => <ConversationFailed space={space} error={error} onRetry={retry} />}
      >
        <Content
          space={space}
          conversationId={conversationId}
          anchorId={messageId ?? null}
          readThreadId={readThreadId}
          onOpenThread={openThread}
        />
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
      onReading={setReadingThread}
      onClose={closeThread}
    />
  );

  if (!wide) {
    // In a narrow window the thread sits in place of the conversation.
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
  // The conversation's view that the thread stands in place of.
  conversation: ReactNode;
  children: ReactNode;
}

// The thread alone in a narrow window. Whoever does not belong to the conversation or has lost it does not read its
// threads and sees the conversation instead: it says why and leads on.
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

// What the conversation's view does on the side, this place does for the thread without it: set the window title and
// remember the conversation as last opened.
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
  // The thread the person is reading at its end next to the history; null if none.
  readThreadId: string | null;
  onOpenThread: (message: Message) => void;
}

function Content({ space, conversationId, anchorId, readThreadId, onOpenThread }: ContentProps) {
  const messages = useMessages();
  const navigate = useNavigate();
  const actions = useChannelActions(space);
  const state = useConversation(space, conversationId, actions.departing);
  const member = state.status === "ready" && state.conversation.membership !== null;
  const gone = state.status === "gone";
  useLastConversation(space.id, conversationId, member);

  // The open conversation no longer exists for the person: back to the Space's overview, with a word about it.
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
      {/* Another permalink reopens the history at its message. */}
      <Area key={anchorId} pending={<HistoryPending />}>
        <MessageHistory
          space={space}
          conversation={conversation}
          anchorId={anchorId}
          readThreadId={readThreadId}
          onOpenThread={onOpenThread}
        />
      </Area>
      <Area>
        {conversation.archivedAt !== null ? <ArchivedNotice /> : <Composer space={space} conversation={conversation} />}
      </Area>
    </>
  );
}
