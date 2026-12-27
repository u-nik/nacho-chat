import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { SidebarFailure } from "@/components/sidebar/sidebar-failure";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { isComposing } from "@/lib/composer";
import type { DirectsView } from "@/lib/directs";
import { registerDirects, takeDirectsFocus } from "@/lib/directs-in-view";
import { seesWholeSpace } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { DirectList } from "./direct-list";
import { useListPlace } from "./use-list-place";

interface DirectsPanelProps {
  space: Space;
  view: DirectsView;
  onView: (view: DirectsView) => void;
  // In the sidebar's place, where only the list scrolls; on the page everything does.
  onShell: boolean;
  onNew: () => void;
}

// All direct messages of the person in the Space: the field that narrows them by name, "Unread only" and the list.
export function DirectsPanel({ space, view, onView, onShell, onNew }: DirectsPanelProps) {
  const messages = useMessages();
  const texts = messages.directs;
  const switchId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const place = useListPlace(field, list);
  const [query, setQuery] = useState(place.query);
  // Kept as it is typed: another width of the window puts another panel in the place of this one.
  const type = (typed: string) => {
    setQuery(typed);
    place.keep(typed);
  };
  // The groups of the Space stay loaded while no sidebar is there: for the counters (SpaceSidebar), and for the entry of
  // a message that mentions one, which its event does not name.
  useQuery({ ...groupQueries.list(space.id), enabled: seesWholeSpace(space.membership.role) });
  const focusSearch = useCallback(() => field.current?.focus(), []);

  // The entries as they stand in the list; none while it loads and after an error.
  const shown = useRef<readonly string[]>([]);
  // For the keyboard shortcuts.
  useEffect(() => registerDirects({ view, ids: () => shown.current, focusSearch }), [view, focusSearch]);

  // Whoever came by the keyboard shortcut wants to type a name.
  useEffect(() => {
    if (takeDirectsFocus("search")) {
      focusSearch();
    }
  }, [focusSearch]);

  // From the field into the list: down to its first entry, up to its last; Enter opens the first.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(event.nativeEvent) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const entries: HTMLElement[] = [...(list.current?.querySelectorAll("a") ?? [])];
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        entries[0]?.focus();
        break;
      case "ArrowUp":
        event.preventDefault();
        entries.at(-1)?.focus();
        break;
      case "Enter":
        event.preventDefault();
        entries[0]?.click();
        break;
      case "Escape":
        if (query !== "") {
          event.preventDefault();
          type("");
        }
        break;
    }
  };
  return (
    <>
      <div className={cn("flex shrink-0 flex-col gap-3", onShell && "px-4 pt-2 pb-3")}>
        <Input
          ref={field}
          type="search"
          value={query}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label={texts.search}
          placeholder={texts.searchPlaceholder}
          autoComplete="off"
          className={cn(onShell && "h-9")}
          data-testid="directs-search"
        />
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            checked={view === "unread"}
            onCheckedChange={(checked) => onView(checked ? "unread" : "all")}
            data-testid="directs-unread-only"
          />
          <Label htmlFor={switchId}>{texts.onlyUnread}</Label>
        </div>
      </div>
      {/* Entries go once they are read, and the error on another try: focus stays in the list. */}
      <FocusKeeper
        className={cn(onShell && "relative min-h-0 flex-1 overflow-y-auto px-2 pb-3")}
        testId="directs-region"
      >
        <Area
          pending={<LoadingLines label={messages.loading} testId="directs-pending" rows={6} avatar="sm" lines={1} />}
          fallback={(error, retry) =>
            onShell ? (
              <SidebarFailure text={texts.failed} onRetry={retry} testId="directs-error" retryTestId="directs-retry" />
            ) : (
              <ErrorPanel error={error} onRetry={retry} />
            )
          }
        >
          <DirectList
            space={space}
            view={view}
            query={query}
            onShell={onShell}
            listRef={list}
            shownRef={shown}
            onShown={place.returnTo}
            onNew={onNew}
            focusSearch={focusSearch}
          />
        </Area>
      </FocusKeeper>
    </>
  );
}
