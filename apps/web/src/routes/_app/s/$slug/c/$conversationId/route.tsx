import { useHotkey } from "@tanstack/react-hotkeys";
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
import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { CallBar } from "@/components/call/call-bar";
import { CallStage } from "@/components/call/call-stage";
import { useChannelActions } from "@/components/channel/use-channel-actions";
import { Composer } from "@/components/composer/composer";
import { ArchivedNotice } from "@/components/conversation/archived-notice";
import { ConversationFailed } from "@/components/conversation/conversation-failed";
import { ConversationHeader } from "@/components/conversation/conversation-header";
import { ConversationPending } from "@/components/conversation/conversation-pending";
import { JoinChannel } from "@/components/conversation/join-channel";
import type { PinsControl } from "@/components/conversation/pins-button";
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
import { PinsPanel } from "@/components/pins/pins-panel";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadPanel } from "@/components/thread/thread-panel";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { HOTKEYS } from "@/constants/hotkeys";
import { useCallStore } from "@/lib/call-session";
import type { EditLast } from "@/lib/composer";
import { conversationQueries, loadConversation } from "@/lib/queries/conversations";
import { useFocusSignal } from "@/lib/realtime/use-typing";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";

// The open thread is in the URL: it survives a reload and can be shared. `reply` is the reply in it at which it opens.
// Whatever is not an ID there counts as not given. `pins` opens the column with the pinned messages in the same place,
// unless a thread is open.
const searchSchema = z.object({
  thread: z.uuid().optional().catch(undefined),
  reply: z.uuid().optional().catch(undefined),
  pins: z.boolean().optional().catch(undefined),
});

// A conversation: header, history and composer, with a thread or the pinned messages to the right when needed, or over
// it in a narrow window. The subroutes only determine where the history opens.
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
const WITH_PINS = ["conversation-column", "pins-column"];
const WITHOUT_THREAD = ["conversation-column"];

// In a narrow window, the column of a thread or of the pinned messages lies over the conversation instead of next to
// it.
const LAYERED = "relative [&>[data-layer]]:absolute [&>[data-layer]]:inset-0 [&>[data-layer]]:z-10";

// Whose focus request is open: the column's after the keyboard shortcut opened it, the button's after it closed.
type FocusRequest = "pins" | "button" | null;
// What lies in the column beside or over the conversation.
type Side = "thread" | "pins";
type SideSearch = { thread?: string; reply?: string; pins?: boolean };

function ConversationRoute() {
  const messages = useMessages();
  const space = useSpace();
  const { conversationId } = Route.useParams();
  const { thread, reply, pins } = Route.useSearch();
  const { messageId } = useParams({ strict: false });
  const navigate = Route.useNavigate();
  const router = useRouter();
  const wide = useWideLayout();
  const own = useQuery({
    ...conversationQueries.list(space.id),
    select: (list) => list.items.find((entry) => entry.id === conversationId && entry.membership !== null) ?? null,
  }).data;
  // The right-hand column holds a thread or the pinned messages, a thread first. Whoever does not belong to the
  // conversation or has lost it does not read its threads or pins: in a narrow window they see the conversation instead,
  // which says why and leads on. Next to it, the column says so itself.
  const sideAllowed = wide || (own ?? null) !== null;
  const side: Side | null = !sideAllowed ? null : thread !== undefined ? "thread" : pins === true ? "pins" : null;
  const layered = !wide && side !== null;
  const layout = usePanelLayout(
    "conversation",
    !wide || side === null ? WITHOUT_THREAD : side === "thread" ? WITH_THREAD : WITH_PINS,
  );
  // The thread next to it also belongs to the conversation in front. Whoever does not belong to it hears nothing: the
  // server decides that.
  useFocusSignal(space.id, conversationId);
  const covered = useRef<HTMLElement>(null);
  const layer = useRef<HTMLElement>(null);
  const pinsRegion = useRef<HTMLElement>(null);
  useFocusIntoLayer(layered, covered, side === "pins" ? pinsRegion : layer);

  // The column comes and goes, the URL below it stays: on a permalink the linked message would otherwise be dropped,
  // and the history would reopen at another spot.
  const showSide = useCallback(
    (search: SideSearch, history: Pick<NavigateOptions, "replace" | "state">) =>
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
  // A thread or the pinned messages opened from the conversation get an entry of their own: going back closes them.
  // What opens while one of them is open takes its place.
  const openSide = useCallback(
    (search: SideSearch) => {
      const now = router.state.location.search;
      const open = now.thread !== undefined || now.pins === true;
      void showSide(
        search,
        open
          ? { replace: true, state: (state) => (state.sideOpened === true ? { sideOpened: true } : {}) }
          : { state: { sideOpened: true } },
      );
    },
    [showSide, router],
  );
  // A reply in the history opens the thread it is in, at itself.
  const openThread = useCallback(
    (message: Message) =>
      openSide(
        message.threadRootId === null ? { thread: message.id } : { thread: message.threadRootId, reply: message.id },
      ),
    [openSide],
  );
  // Back to the entry the column was opened from; a column that came with the address gives way in its entry.
  const closeSide = useCallback(() => {
    if (router.state.location.state.sideOpened === true) {
      router.history.back();
    } else {
      void showSide({}, { replace: true });
    }
  }, [router, showSide]);

  // Closed from inside, the column takes focus with it: focus continues at the header's button.
  const pinsButton = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<FocusRequest>(null);
  const takeFocus = useCallback((who: Exclude<FocusRequest, null>) => {
    const due = focusRequest.current === who;
    if (due) {
      focusRequest.current = null;
    }
    return due;
  }, []);
  const takePinsFocus = useCallback(() => takeFocus("pins"), [takeFocus]);
  const togglePins = useCallback(
    (byKeyboard: boolean) => {
      const closing = side === "pins";
      // The keyboard shortcut opens only what the header's button offers: the button is there for members.
      if (!closing && pinsButton.current === null) {
        return;
      }
      const inColumn = pinsRegion.current?.contains(document.activeElement) ?? false;
      focusRequest.current = closing ? (inColumn ? "button" : null) : byKeyboard ? "pins" : null;
      if (closing) {
        closeSide();
      } else {
        openSide({ pins: true });
      }
    },
    [side, closeSide, openSide],
  );
  const pinsControl = useMemo<PinsControl>(
    () => ({
      open: side === "pins",
      toggle: () => togglePins(false),
      buttonRef: pinsButton,
      takeFocus: () => takeFocus("button"),
    }),
    [side, togglePins, takeFocus],
  );
  const closePins = () => {
    focusRequest.current = "button";
    closeSide();
  };
  useHotkey(HOTKEYS["pins.toggle"], () => togglePins(true));

  const conversation = (
    <CoveredContext value={layered}>
      <main
        ref={covered}
        className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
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
            pins={pinsControl}
          />
        </Area>
        <Outlet />
      </main>
    </CoveredContext>
  );

  // The same tree in every width: crossing it moves the column next to the conversation or over it, without either
  // being mounted anew. Below the width for columns nothing is resized.
  return (
    <>
      <ResizablePanelGroup
        id="conversation-columns"
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
        className={wide ? undefined : LAYERED}
        // Side by side the columns hold floating panels, which clip their own content: their shadows stay visible.
        style={wide ? { overflow: "visible" } : undefined}
      >
        <ResizablePanel
          id="conversation-column"
          // Below the width for columns the column lies over the conversation, which keeps the whole width beneath it.
          minSize={wide ? "30%" : "100%"}
          disabled={!wide}
          className="flex min-w-0"
          style={{ overflow: wide ? "visible" : "hidden" }}
        >
          {conversation}
        </ResizablePanel>
        {side !== null && (
          <>
            <ResizableHandle
              aria-label={side === "thread" ? messages.thread.resize : messages.pins.resize}
              disabled={!wide}
              className={wide ? undefined : "hidden"}
              data-testid={side === "thread" ? "thread-resize" : "pins-resize"}
            />
            <ResizablePanel
              id={side === "thread" ? "thread-column" : "pins-column"}
              key={side}
              defaultSize={400}
              minSize={wide ? 320 : 0}
              maxSize={wide ? "60%" : "100%"}
              disabled={!wide}
              groupResizeBehavior="preserve-pixel-size"
              className="flex min-w-0"
              style={{ overflow: wide ? "visible" : "hidden" }}
              data-layer={layered || undefined}
            >
              {side === "thread" && thread !== undefined ? (
                <ThreadPanel
                  ref={layer}
                  space={space}
                  conversationId={conversationId}
                  rootId={thread}
                  anchorId={reply ?? null}
                  onClose={closeSide}
                />
              ) : (
                <PinsPanel
                  space={space}
                  conversationId={conversationId}
                  wide={wide}
                  onClose={closePins}
                  regionRef={pinsRegion}
                  takeFocus={takePinsFocus}
                />
              )}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {layered && own != null && <LayerTitle space={space} conversation={own} side={side} />}
    </>
  );
}

// The column over its conversation names itself in the window title; the conversation below leaves the title to it.
function LayerTitle({ space, conversation, side }: { space: Space; conversation: Conversation; side: Side }) {
  const messages = useMessages();
  const name = useConversationName(space)(conversation);
  usePageTitle(side === "thread" ? messages.thread.label(name) : messages.pins.label(name), space.name);
  return null;
}

interface ContentProps {
  space: Space;
  conversationId: string;
  anchorId: string | null;
  onOpenThread: (message: Message) => void;
  pins: PinsControl;
}

function Content({ space, conversationId, anchorId, onOpenThread, pins }: ContentProps) {
  const messages = useMessages();
  const navigate = useNavigate();
  const actions = useChannelActions(space);
  const state = useConversation(space, conversationId, actions.departing);
  const member = state.status === "ready" && state.conversation.membership !== null;
  const nameOf = useConversationName(space);
  // The call of this conversation that the person is in shows above the history; elsewhere it is compact (CallDock).
  const inCall = useCallStore((call) => call.place?.conversationId === conversationId && call.status !== "idle");
  const gone = state.status === "gone";
  // Arrow up in the empty composer reaches into the history next to it.
  const editLast = useRef<EditLast>(null);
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
        <ConversationHeader space={space} conversation={conversation} actions={actions} pins={pins} />
        <JoinChannel space={space} conversation={conversation} />
      </>
    );
  }
  return (
    <>
      <ConversationHeader space={space} conversation={conversation} actions={actions} pins={pins} />
      {inCall ? (
        <CallStage conversation={conversation} name={nameOf(conversation)} />
      ) : (
        <CallBar space={space} conversation={conversation} />
      )}
      {/* Another permalink reopens the history at its message. */}
      <Area key={anchorId} pending={<HistoryPending />}>
        <MessageHistory
          space={space}
          conversation={conversation}
          anchorId={anchorId}
          onOpenThread={onOpenThread}
          editLast={editLast}
        />
      </Area>
      <Area>
        {conversation.archivedAt !== null ? (
          <ArchivedNotice />
        ) : (
          <Composer
            space={space}
            conversation={conversation}
            onEditLast={(returnFocus) => editLast.current?.(returnFocus) ?? false}
          />
        )}
      </Area>
    </>
  );
}
