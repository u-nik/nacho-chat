import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  type NavigateOptions,
  notFound,
  Outlet,
  useNavigate,
  useParams,
  useRouter,
} from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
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
import { CoveredContext } from "@/components/layout/covered";
import { useFocusIntoLayer } from "@/components/layout/use-focus-into-layer";
import { usePageTitle } from "@/components/layout/use-page-title";
import { usePanelLayout } from "@/components/layout/use-panel-layout";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { HistoryPending } from "@/components/message/history-pending";
import { MessageHistory } from "@/components/message/message-history";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadPanel } from "@/components/thread/thread-panel";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { conversationQueries, loadConversation } from "@/lib/queries/conversations";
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

// A conversation: header, history and composer, with a thread to the right when needed, or over it in a narrow window.
// The subroutes only determine where the history opens.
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

// In a narrow window, the thread column lies over the conversation instead of next to it.
const LAYERED = "relative [&>[data-layer]]:absolute [&>[data-layer]]:inset-0 [&>[data-layer]]:z-10";

function ConversationRoute() {
  const messages = useMessages();
  const space = useSpace();
  const { conversationId } = Route.useParams();
  const { thread, reply } = Route.useSearch();
  const { messageId } = useParams({ strict: false });
  const navigate = Route.useNavigate();
  const router = useRouter();
  const wide = useWideLayout();
  const own = useQuery({
    ...conversationQueries.list(space.id),
    select: (list) => list.items.find((entry) => entry.id === conversationId && entry.membership !== null) ?? null,
  }).data;
  // Whoever does not belong to the conversation or has lost it does not read its threads: in a narrow window they see
  // the conversation instead, which says why and leads on. Next to it, the thread column says so itself.
  const shownThread = thread !== undefined && (wide || (own ?? null) !== null) ? thread : undefined;
  const layered = !wide && shownThread !== undefined;
  const layout = usePanelLayout("conversation", wide && shownThread !== undefined ? WITH_THREAD : WITHOUT_THREAD);
  // The thread next to it also belongs to the conversation in front. Whoever does not belong to it hears nothing: the
  // server decides that.
  useFocusSignal(space.id, conversationId);
  const covered = useRef<HTMLElement>(null);
  const layer = useRef<HTMLElement>(null);
  useFocusIntoLayer(layered, covered, layer);

  // The thread comes and goes, the URL below it stays: on a permalink the linked message would otherwise be dropped,
  // and the history would reopen at another spot.
  const showThread = useCallback(
    (search: { thread?: string }, history: Pick<NavigateOptions, "replace" | "state">) =>
      messageId === undefined
        ? navigate({ search, ...history })
        : navigate({
            to: "/s/$slug/c/$conversationId/m/$messageId",
            params: (now) => ({ ...now, messageId }),
            search,
            ...history,
          }),
    [navigate, messageId],
  );
  // A thread opened from the conversation gets an entry of its own: going back closes it. Another thread takes the
  // place of the open one.
  const openThread = useCallback(
    (message: Message) => {
      const open = router.state.location.search.thread !== undefined;
      void showThread(
        { thread: message.id },
        open
          ? { replace: true, state: (state) => (state.threadOpened === true ? { threadOpened: true } : {}) }
          : { state: { threadOpened: true } },
      );
    },
    [showThread, router],
  );
  // Back to the entry the thread was opened from; a thread that came with the address gives way in its entry.
  const closeThread = () => {
    if (router.state.location.state.threadOpened === true) {
      router.history.back();
    } else {
      void showThread({}, { replace: true });
    }
  };

  const conversation = (
    <CoveredContext value={layered}>
      <main
        ref={covered}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
        // Under the thread the conversation stays as it is (position, draft, an edit in progress), out of reach.
        inert={layered}
        data-testid="conversation"
        data-conversation-id={conversationId}
        data-covered={layered}
      >
        {/* The key separates the conversations: editing mode, reading position and errors do not belong to the next
            one. Waiting and failing views also set the window title. */}
        <Area
          key={conversationId}
          pending={<ConversationPending space={space} />}
          fallback={(error, retry) => <ConversationFailed space={space} error={error} onRetry={retry} />}
        >
          <Content
            space={space}
            conversationId={conversationId}
            anchorId={messageId ?? null}
            onOpenThread={openThread}
          />
        </Area>
        <Outlet />
      </main>
    </CoveredContext>
  );

  // The same tree in every width: crossing it moves the thread next to the conversation or over it, without either
  // being mounted anew. Below the width for columns nothing is resized.
  return (
    <>
      <ResizablePanelGroup
        id="conversation-columns"
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
        className={wide ? undefined : LAYERED}
      >
        <ResizablePanel
          id="conversation-column"
          // Below the width for columns the thread lies over the conversation, which keeps the whole width beneath it.
          minSize={wide ? "30%" : "100%"}
          disabled={!wide}
          className="flex min-w-0"
          style={{ overflow: "hidden" }}
        >
          {conversation}
        </ResizablePanel>
        {shownThread !== undefined && (
          <>
            <ResizableHandle
              aria-label={messages.thread.resize}
              disabled={!wide}
              className={wide ? undefined : "hidden"}
              data-testid="thread-resize"
            />
            <ResizablePanel
              id="thread-column"
              defaultSize={400}
              minSize={wide ? 320 : 0}
              maxSize={wide ? "60%" : "100%"}
              disabled={!wide}
              groupResizeBehavior="preserve-pixel-size"
              className="flex min-w-0"
              style={{ overflow: "hidden" }}
              data-layer={layered || undefined}
            >
              <ThreadPanel
                ref={layer}
                space={space}
                conversationId={conversationId}
                rootId={shownThread}
                anchorId={reply ?? null}
                onClose={closeThread}
              />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {layered && own != null && <ThreadLayerTitle space={space} conversation={own} />}
    </>
  );
}

// The thread over its conversation names itself in the window title; the conversation below leaves the title to it.
function ThreadLayerTitle({ space, conversation }: { space: Space; conversation: Conversation }) {
  const messages = useMessages();
  const name = useConversationName(space)(conversation);
  usePageTitle(messages.thread.label(name), space.name);
  return null;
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
        <MessageHistory space={space} conversation={conversation} anchorId={anchorId} onOpenThread={onOpenThread} />
      </Area>
      <Area>
        {conversation.archivedAt !== null ? <ArchivedNotice /> : <Composer space={space} conversation={conversation} />}
      </Area>
    </>
  );
}
