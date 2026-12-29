import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { CHANNEL_NAME_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { channelSearch } from "@/lib/channels";
import { isComposing } from "@/lib/composer";
import { type GuestChannel, guestChannelChoices } from "@/lib/invitations";
import { conversationQueries } from "@/lib/queries/conversations";
import { useSettled } from "@/lib/use-settled";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";

interface GuestChannelPickerProps {
  space: Space;
  selected: readonly GuestChannel[];
  onToggle: (channel: GuestChannel) => void;
  disabled: boolean;
  error: string | null;
  // Error code for tests (`data-code`).
  errorCode: string | null;
}

// The channels a guest joins: those the inviting person sees, i.e. their own (from the sidebar's list) and the public
// ones of the Space (from the directory, which the server searches and pages). Whatever is selected stays at the top,
// even if the search no longer finds it.
export function GuestChannelPicker({ space, selected, onToggle, disabled, error, errorCode }: GuestChannelPickerProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.invitations.email;
  const id = useId();
  const [text, setText] = useState("");
  // null: no channel can have this name; the directory is not asked then.
  const search = channelSearch(text);
  // The directory is asked once the typing rests; until then the list shows of the previous matches what still matches.
  const asked = useSettled(search);
  const waiting = asked !== search;
  // Read only: the space's layout loads the person's own conversations.
  const own = useQuery({ ...conversationQueries.list(space.id), enabled: false }).data?.items ?? [];
  const directory = useInfiniteQuery({
    ...conversationQueries.channels(space.id, asked ?? ""),
    enabled: asked !== null,
    placeholderData: keepPreviousData,
  });
  const browsed = directory.data?.pages.flatMap((page) => page.items) ?? [];
  const max = LIMITS.guestChannelsPerInvitation;
  const choices = search === null ? [] : guestChannelChoices(own, browsed, search, locale);
  const shown = [...selected, ...choices.filter((channel) => !selected.some((entry) => entry.id === channel.id))];
  const full = selected.length >= max;
  const settled = search === null || (!waiting && directory.isSuccess && !directory.isPlaceholderData);
  const describedBy = [error === null ? null : `${id}-error`, `${id}-hint`].filter(Boolean).join(" ");

  return (
    <fieldset
      aria-describedby={describedBy}
      className="flex flex-col gap-3"
      data-testid="guest-channel-picker"
      data-settled={settled}
    >
      <legend className="pb-1 text-label">{texts.channels}</legend>
      <Input
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        // Enter belongs to the search here: only the form's own button sends the invitation. An input method (IME)
        // keeps its Enter.
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposing(event.nativeEvent)) {
            event.preventDefault();
          }
        }}
        aria-label={texts.channelSearch}
        placeholder={texts.channelSearchPlaceholder}
        maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        className="max-w-sm"
        data-testid="guest-channel-search"
      />
      {/* "Try again" gives way to the list: focus stays in the area instead of falling to the start of the page. */}
      <FocusKeeper className="gap-3">
        {/* The directory failed to reload: the choices it had stay, and the error is said next to them. */}
        {directory.isError && !directory.isFetchNextPageError && (directory.data !== undefined || shown.length > 0) && (
          <ErrorNote error={directory.error} testId="guest-channels-error" />
        )}
        {directory.isError && !directory.isFetchNextPageError && directory.data === undefined && shown.length === 0 ? (
          <ErrorPanel error={directory.error} onRetry={() => void directory.refetch()} />
        ) : shown.length === 0 ? (
          settled && (
            <p
              className="rounded-surface border border-border p-4 text-center text-muted"
              data-testid="guest-channels-empty"
            >
              {text.trim() === "" ? texts.channelsNone : texts.channelsNoMatch}
            </p>
          )
        ) : (
          <ul
            aria-label={texts.channelOptions}
            className={cn(
              "flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-surface border border-border",
              error !== null && "border-danger",
            )}
            data-testid="guest-channel-options"
          >
            {shown.map((channel) => {
              const checked = selected.some((entry) => entry.id === channel.id);
              const optionId = `${id}-${channel.id}`;
              return (
                <li key={channel.id} className="flex items-center gap-3 px-3">
                  <Checkbox
                    id={optionId}
                    checked={checked}
                    onCheckedChange={() => onToggle(channel)}
                    disabled={disabled || (full && !checked)}
                    data-testid="guest-channel-option"
                    data-channel-id={channel.id}
                    data-name={channel.name}
                  />
                  <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-2">
                    <ConversationIcon kind={channel.kind} className="size-4 shrink-0 text-muted" />
                    <span className="truncate text-label">{channel.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {directory.isFetchNextPageError && (
          <ErrorPanel error={directory.error} onRetry={() => void directory.fetchNextPage()} />
        )}
      </FocusKeeper>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-muted" data-testid="guest-channels-count" data-count={selected.length}>
          {texts.channelsSelected({ count: selected.length, max })}
        </p>
        {directory.hasNextPage && !directory.isFetchNextPageError && (
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled || directory.isFetchingNextPage}
            onClick={() => void directory.fetchNextPage()}
            data-testid="guest-channels-more"
          >
            {directory.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        )}
      </div>
      {directory.isFetching && !directory.isFetchingNextPage && (
        <p role="status" className="text-caption text-muted" data-testid="guest-channels-pending">
          {texts.channelsSearching}
        </p>
      )}
      <p id={`${id}-hint`} className="text-caption text-muted">
        {texts.channelsHint({ max })}
      </p>
      {error !== null && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-caption text-danger"
          data-testid="guest-channels-error"
          data-code={errorCode ?? undefined}
        >
          {error}
        </p>
      )}
    </fieldset>
  );
}
