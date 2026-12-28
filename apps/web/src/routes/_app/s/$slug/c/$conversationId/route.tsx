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
import { ComposerArea } from "@/components/composer/composer-area";
import { ComposerPlaceContext } from "@/components/composer/composer-place";
import type { ColumnControl } from "@/components/conversation/column-control";
import { ConversationFailed } from "@/components/conversation/conversation-failed";
import { ConversationHeader } from "@/components/conversation/conversation-header";
import { ConversationPending } from "@/components/conversation/conversation-pending";
import { JoinChannel } from "@/components/conversation/join-channel";
import { useConversation } from "@/components/conversation/use-conversation";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { useLastConversation } from "@/components/conversation/use-last-conversation";
import { FilesPanel } from "@/components/files/files-panel";
import { Area } from "@/components/layout/area";
import { CoveredContext } from "@/components/layout/covered";
import { useFocusIntoLayer } from "@/components/layout/use-focus-into-layer";
import { usePageTitle } from "@/components/layout/use-page-title";
import { usePanelLayout } from "@/components/layout/use-panel-layout";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { LinkBar } from "@/components/links/link-bar";
import { HistoryPending } from "@/components/message/history-pending";
import { MessageHistory } from "@/components/message/message-history";
import { PinsPanel } from "@/components/pins/pins-panel";
import { useSpace } from "@/components/space/use-active-space";
import { ThreadPanel } from "@/components/thread/thread-panel";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { HOTKEYS } from "@/constants/hotkeys";
import { useCallStore } from "@/lib/call-session";
import type { EditLast } from "@/lib/composer";
import { isChannel } from "@/lib/conversations";
import { DIRECTS_VIEWS, keptDirects } from "@/lib/directs";
import { conversationQueries, loadConversation } from "@/lib/queries/conversations";
import { loadDrafts } from "@/lib/queries/drafts";
import { useFocusSignal } from "@/lib/realtime/use-typing";
import * as z from "@/lib/schema";
import { type Messages, useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";

// The open thread is in the URL: it survives a reload and can be shared. `reply` is the reply in it at which it opens.
// Whatever is not an ID there counts as not given. `pins` and `files` open the column with the pinned messages or the
// files in the same place, unless a thread is open. `directs` keeps the list of all direct messages in the sidebar's place
// (3.6).
const searchSchema = z.object({
  thread: z.uuid().optional().catch(undefined),
  reply: z.uuid().optional().catch(undefined),
  pins: z.boolean().optional().catch(undefined),
  files: z.boolean().optional().catch(undefined),
  directs: z.enum(DIRECTS_VIEWS).optional().catch(undefined),
});

// A conversation: header, links, history and composer, with a thread, the pinned messages or the files to the right when
// needed, or over it in a narrow window. The subroutes only determine where the history opens.
export const Route = createFileRoute("/_app/s/$slug/c/$conversationId")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    // The composer opens with what was begun on another device: whoever starts to write before it is there would write
    // over it.
    const [loaded] = await Promise.all([
      loadConversation(context.queryClient, params.slug, params.conversationId),
      loadDrafts(context.queryClient, params.slug),
    ]);
    if (loaded === "missing") {
      throw notFound();
    }
  },
  component: ConversationRoute,
});

// What lies in the column beside or over the conversation.
type Side = "thread" | Gathered;
// What the conversation gathered: its button in the header opens it.
type Gathered = "pins" | "files";
type SideSearch = { thread?: string; reply?: string; pins?: boolean; files?: boolean };

const COLUMNS: Record<Side, string[]> = {
  thread: ["conversation-column", "thread-column"],
  pins: ["conversation-column", "pins-column"],
  files: ["conversation-column", "files-column"],
};
const ALONE = ["conversation-column"];

// In a narrow window, the column lies over the conversation instead of next to it.
const LAYERED = "relative [&>[data-layer]]:absolute [&>[data-layer]]:inset-0 [&>[data-layer]]:z-10";

// Whose focus request is open: the column's after the keyboard shortcut opened it, or that of a button after its column
// closed.
type FocusRequest = "column" | Gathered | null;

function ConversationRoute() {
  const messages = useMessages();
  const space = useSpace();
  const { conversationId } = Route.useParams();
  const { thread, reply, pins, files } = Route.useSearch();
  const { messageId } = useParams({ strict: false });
  const navigate = Route.useNavigate();
  const router = useRouter();
  const wide = useWideLayout();
  const own = useQuery({
    ...conversationQueries.list(space.id),
    select: (list) => list.items.find((entry) => entry.id === conversationId && entry.membership !== null) ?? null,
  }).data;
  // The right-hand column holds a thread, the pinned messages or the files, in this order. Whoever does not belong to
  // the conversation or has lost it does not read them: in a narrow window they see the conversation instead, which says
  // why and leads on. Next to it, the column says so itself.
  const sideAllowed = wide || (own ?? null) !== null;
  const asked: Side | null = thread !== undefined ? "thread" : pins === true ? "pins" : files === true ? "files" : null;
  const side = sideAllowed ? asked : null;
  const layered = !wide && side !== null;
  const layout = usePanelLayout("conversation", !wide || side === null ? ALONE : COLUMNS[side]);
  // The thread next to it also belongs to the conversation in front. Whoever does not belong to it hears nothing: the
  // server decides that.
  useFocusSignal(space.id, conversationId);
  const covered = useRef<HTMLElement>(null);
  const layer = useRef<HTMLElement>(null);
  // The column of the pinned messages or of the files.
  const region = useRef<HTMLElement>(null);
  useFocusIntoLayer(layered, covered, side === "thread" ? layer : region);

  // The column comes and goes, the URL below it stays: on a permalink the linked message would otherwise be dropped,
  // and the history would reopen at another spot.
  const showSide = useCallback(
    (sideSearch: SideSearch, history: Pick<NavigateOptions, "replace" | "state">) => {
      const search = { ...keptDirects(router.state.location.search), ...sideSearch };
      return messageId === undefined
        ? navigate({ search, ...history })
        : navigate({
            to: "/s/$slug/c/$conversationId/m/$messageId",
            params: (now) => ({ ...now, messageId }),
            search,
            ...history,
          });
    },
    [navigate, messageId, router],
  );
  // A column opened from the conversation gets an entry of its own: going back closes it. What opens while one is open
  // takes its place.
  const openSide = useCallback(
    (search: SideSearch) => {
      const now = router.state.location.search;
      const open = now.thread !== undefined || now.pins === true || now.files === true;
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

  // Closed from inside, the column takes focus with it: focus continues at the header's button, for the files in a narrow
  // window at the conversation's menu.
  const pinsButton = useRef<HTMLButtonElement>(null);
  const filesButton = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<FocusRequest>(null);
  const takeFocus = useCallback((who: Exclude<FocusRequest, null>) => {
    const due = focusRequest.current === who;
    if (due) {
      focusRequest.current = null;
    }
    return due;
  }, []);
  const takeColumnFocus = useCallback(() => takeFocus("column"), [takeFocus]);
  const toggle = useCallback(
    (what: Gathered, byKeyboard: boolean) => {
      const closing = side === what;
      // The keyboard shortcut opens only what the header's button offers: the button is there for members.
      if (!closing && (what === "pins" ? pinsButton : filesButton).current === null) {
        return;
      }
      const inColumn = region.current?.contains(document.activeElement) ?? false;
      focusRequest.current = closing ? (inColumn ? what : null) : byKeyboard ? "column" : null;
      if (closing) {
        closeSide();
      } else {
        openSide({ [what]: true });
      }
    },
    [side, closeSide, openSide],
  );
  const pinsControl = useMemo<ColumnControl>(
    () => ({
      open: side === "pins",
      toggle: () => toggle("pins", false),
      buttonRef: pinsButton,
      takeFocus: () => takeFocus("pins"),
    }),
    [side, toggle, takeFocus],
  );
  const filesControl = useMemo<ColumnControl>(
    () => ({
      open: side === "files",
      toggle: () => toggle("files", false),
      buttonRef: filesButton,
      takeFocus: () => takeFocus("files"),
    }),
    [side, toggle, takeFocus],
  );
  useHotkey(HOTKEYS["pins.toggle"], () => toggle("pins", true));
  useHotkey(HOTKEYS["files.toggle"], () => toggle("files", true));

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
            files={filesControl}
          />
        </Area>
        <Outlet />
      </main>
    </CoveredContext>
  );

  const Panel = side === "files" ? FilesPanel : PinsPanel;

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
              aria-label={sideTexts(messages)[side].resize}
              disabled={!wide}
              className={wide ? undefined : "hidden"}
              data-testid={`${side}-resize`}
            />
            <ResizablePanel
              id={`${side}-column`}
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
                <Panel
                  space={space}
                  conversationId={conversationId}
                  wide={wide}
                  onClose={() => {
                    focusRequest.current = side === "files" ? "files" : "pins";
                    closeSide();
                  }}
                  regionRef={region}
                  takeFocus={takeColumnFocus}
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

// What names a column: over its conversation, and at the edge that sets its width.
function sideTexts(messages: Messages) {
  return { thread: messages.thread, pins: messages.pins, files: messages.conversationFiles };
}

// The column over its conversation names itself in the window title; the conversation below leaves the title to it.
function LayerTitle({ space, conversation, side }: { space: Space; conversation: Conversation; side: Side }) {
  const messages = useMessages();
  const name = useConversationName(space)(conversation);
  usePageTitle(sideTexts(messages)[side].label({ name }), space.name);
  return null;
}

interface ContentProps {
  space: Space;
  conversationId: string;
  anchorId: string | null;
  onOpenThread: (message: Message) => void;
  pins: ColumnControl;
  files: ColumnControl;
}

function Content({ space, conversationId, anchorId, onOpenThread, pins, files }: ContentProps) {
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
  // The names in it can go into its composer (the profile card).
  const place = useMemo(() => ({ conversationId, threadRootId: null }), [conversationId]);
  useLastConversation(space.id, conversationId, member, member && !isChannel(state.conversation));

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
        <ConversationHeader space={space} conversation={conversation} actions={actions} pins={pins} files={files} />
        <JoinChannel space={space} conversation={conversation} />
      </>
    );
  }
  return (
    <ComposerPlaceContext value={place}>
      <ConversationHeader space={space} conversation={conversation} actions={actions} pins={pins} files={files} />
      <LinkBar space={space} conversation={conversation} />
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
        <ComposerArea
          space={space}
          conversation={conversation}
          onEditLast={(returnFocus) => editLast.current?.(returnFocus) ?? false}
        />
      </Area>
    </ComposerPlaceContext>
  );
}
