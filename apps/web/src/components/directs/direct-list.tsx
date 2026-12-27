import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type RefObject, useCallback, useEffect, useLayoutEffect } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { Button } from "@/components/ui/button";
import { rowAfterKey } from "@/lib/activity";
import { requestComposerFocus } from "@/lib/composer-focus";
import { isChannel } from "@/lib/conversations";
import { type DirectsView, directEntries, shownDirects } from "@/lib/directs";
import { registerDirects } from "@/lib/directs-in-view";
import { conversationQueries } from "@/lib/queries/conversations";
import { directQueries } from "@/lib/queries/directs";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { ConversationList, Space } from "@/types";
import { DirectRow } from "./direct-row";
import { useHeldOrder } from "./use-held-order";

interface DirectListProps {
  space: Space;
  view: DirectsView;
  // What is typed in the search field.
  query: string;
  // In the sidebar's place, not on a page of its own.
  onShell: boolean;
  listRef: RefObject<HTMLUListElement | null>;
  // Before a conversation takes the place of the list.
  onLeave: () => void;
  // The list is there, also after it had to load.
  onShown: () => void;
  onNew: () => void;
  focusSearch: () => void;
}

const channelNames = (list: ConversationList) =>
  Object.fromEntries(list.items.filter(isChannel).map((entry) => [entry.id, entry.name]));

function withModifier(event: MouseEvent | KeyboardEvent): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

function startOfToday(): number {
  return new Date().setHours(0, 0, 0, 0);
}

// The person's direct messages, the one in which something was said last first. An entry stays where it is while the
// person has the list in hand (useHeldOrder); the arrow keys lead from one to the next, and from the first back into the
// search field.
export function DirectList({
  space,
  view,
  query,
  onShell,
  listRef,
  onLeave,
  onShown,
  onNew,
  focusSearch,
}: DirectListProps) {
  const { deletedAccount } = useMessages().members;
  const { data: conversations } = useSuspenseQuery(conversationQueries.list(space.id));
  const { data: directs } = useSuspenseQuery(directQueries.list(space.id));
  // The same object until a name changes: the entries read their texts again only then.
  const { data: channels = {} } = useQuery({
    ...conversationQueries.list(space.id),
    enabled: false,
    select: channelNames,
  });
  const nameOf = useConversationName(space);
  const openId = useParams({ strict: false, select: (params) => params.conversationId ?? null });
  const entries = directEntries(conversations.items, directs);
  const byId = new Map(entries.map((entry) => [entry.conversation.id, entry]));
  const shown = shownDirects(entries, {
    view,
    query,
    openId,
    ownMemberId: space.membership.memberId,
    deletedAccount,
  });
  const { ids, handlers } = useHeldOrder(
    shown.map((entry) => entry.conversation.id),
    new Set(byId.keys()),
    `${view} ${query}`,
  );

  // For the keyboard shortcuts, which follow the list as it stands here.
  useEffect(() => registerDirects({ view, ids, focusSearch }), [view, ids, focusSearch]);
  useLayoutEffect(() => onShown(), [onShown]);
  // Opened from elsewhere, the conversation shows in the list; one that moves does not take the view along.
  // biome-ignore lint/correctness/useExhaustiveDependencies: with each conversation that opens
  useEffect(() => {
    listRef.current?.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest" });
  }, [openId, listRef]);

  const today = startOfToday();
  // Both stay the same from one rendering to the next, for the rows (DirectRow).
  const onOpen = useCallback(
    (event: MouseEvent<HTMLElement>, conversationId: string) => {
      if (withModifier(event)) {
        return;
      }
      onLeave();
      // Whoever opens it by keyboard keeps writing there, as after a keyboard shortcut (composer-focus.ts).
      if (event.detail === 0) {
        requestComposerFocus(conversationId);
      }
    },
    [onLeave],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (withModifier(event)) {
        return;
      }
      const links: HTMLElement[] = [...(listRef.current?.querySelectorAll("a") ?? [])];
      const next = rowAfterKey(event.key, links.indexOf(event.currentTarget), links.length);
      if (next !== null) {
        event.preventDefault();
        links[next]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusSearch();
      }
    },
    [listRef, focusSearch],
  );
  return (
    // The area stays while the list comes and goes with what is typed: a pointer that rests on it leaves it in the end.
    <div className="flex flex-col" {...handlers}>
      {ids.length === 0 ? (
        <Empty view={view} query={query} onShell={onShell} onNew={onNew} />
      ) : (
        <ul
          ref={listRef}
          className={cn(
            "flex flex-col",
            !onShell && "divide-y divide-border overflow-hidden rounded-surface border border-border",
          )}
          data-testid="directs-list"
        >
          {ids.map((id) => {
            const entry = byId.get(id);
            return (
              entry !== undefined && (
                <li key={id} className="min-w-0">
                  <DirectRow
                    space={space}
                    conversation={entry.conversation}
                    last={entry.last}
                    name={nameOf(entry.conversation)}
                    channels={channels}
                    view={view}
                    onShell={onShell}
                    today={today}
                    onOpen={onOpen}
                    onKeyDown={onKeyDown}
                  />
                </li>
              )
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface EmptyProps {
  view: DirectsView;
  query: string;
  onShell: boolean;
  onNew: () => void;
}

// Nothing to show: nobody whose name matches, with the way to somebody new, or nothing unread.
function Empty({ view, query, onShell, onNew }: EmptyProps) {
  const messages = useMessages();
  const texts = messages.directs;
  const heading = onShell ? "text-label" : "text-heading";
  const text = cn("text-muted", onShell && "text-caption");
  if (query.trim() === "") {
    return (
      <div className={cn("flex flex-col gap-1", onShell && "px-2 py-1")} data-testid="directs-empty">
        {view === "unread" ? (
          <>
            <p className={heading}>{texts.nothingUnread.title}</p>
            <p className={text}>{texts.nothingUnread.text}</p>
          </>
        ) : (
          <p className={text}>{messages.sidebar.noDirects}</p>
        )}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col items-start gap-3", onShell && "px-2 py-1")} data-testid="directs-no-match">
      <div role="status" className="flex flex-col gap-1">
        <p className={heading}>{texts.noMatch.title}</p>
        <p className={text}>{view === "unread" ? texts.noMatch.textUnread : texts.noMatch.text}</p>
      </div>
      <Button variant="outline" size="sm" className="bg-surface" onClick={onNew} data-testid="directs-no-match-new">
        <Plus aria-hidden="true" />
        {messages.sidebar.newDirect}
      </Button>
    </div>
  );
}
