import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { isComposing } from "@/lib/composer";
import { externalSpaceOf } from "@/lib/members";
import { offeredMembers } from "@/lib/participants";
import { memberQueries } from "@/lib/queries/members";
import { stillMatching } from "@/lib/suggestions";
import { useSettled } from "@/lib/use-settled";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import { BotBadge } from "./bot-badge";
import { ExternalMark } from "./external-mark";
import { RoleBadge } from "./role-badge";

interface MemberPickerProps {
  space: Space;
  // Only those who do not belong to this conversation yet.
  outside?: string;
  // Only those who belong to this conversation.
  inside?: string;
  // The person themselves can be chosen too (a group); otherwise they are left out.
  withSelf?: boolean;
  // Whoever is known to be chosen already elsewhere (a group's loaded members) is not offered.
  excluded?: readonly string[];
  selected: readonly Member[];
  onToggle: (member: Member) => void;
  // The maximum is reached: nobody more can be added to the selection.
  full?: boolean;
  disabled?: boolean;
  // What appears when, without a search, nobody is available to choose.
  none: string;
  noneTestId: string;
  // Why someone cannot be chosen, such as a guest whom only whoever manages guests adds; null if they can.
  lockOf?: (member: Member) => string | null;
  // Somebody of another Space (3.27) can be chosen: only for a direct message. Elsewhere they come and go with the
  // shared channels and belong to no group.
  externals?: boolean;
}

// A selection from the active members of the Space, without the person themselves unless `withSelf`. The search runs on
// the server once the typing rests, and the list pages further on request: a large Space is never loaded in full.
// Whoever is selected appears at the top, even if the search no longer finds them.
export function MemberPicker({
  space,
  outside,
  inside,
  withSelf = false,
  excluded,
  selected,
  onToggle,
  full = false,
  disabled = false,
  none,
  noneTestId,
  lockOf = () => null,
  externals = false,
}: MemberPickerProps) {
  const messages = useMessages();
  const texts = messages.memberPicker;
  const [search, setSearch] = useState("");
  const query = search.trim();
  const asked = useSettled(query);
  // The typing has not rested yet: the server has not been asked for what is typed.
  const waiting = asked !== query;
  const id = useId();
  const found = useInfiniteQuery({
    ...memberQueries.choices(space.id, asked, {
      ...(outside === undefined ? {} : { outside }),
      ...(inside === undefined ? {} : { inside }),
    }),
    // While typing continues, the previous matches stay, as far as they still match, until the new ones are there.
    placeholderData: keepPreviousData,
  });
  const loaded = found.data?.pages.flatMap((page) => page.items) ?? [];
  const current = found.isPlaceholderData || waiting ? stillMatching(loaded, query) : loaded;
  const shown = [
    ...selected,
    ...offeredMembers(current, withSelf ? null : space.membership.memberId, selected, excluded),
  ];
  // The response to the current search is there.
  const settled = found.isSuccess && !found.isPlaceholderData && !waiting;

  const field = (
    <Input
      type="search"
      value={search}
      onChange={(event) => setSearch(event.target.value)}
      // Enter belongs to the search here: only the form's own button submits the form around the selection. An input
      // method (IME) keeps its Enter.
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isComposing(event.nativeEvent)) {
          event.preventDefault();
        }
      }}
      aria-label={texts.search}
      placeholder={texts.searchPlaceholder}
      autoComplete="off"
      disabled={disabled}
      data-testid="member-search"
    />
  );

  if (found.isError && !found.isFetchNextPageError) {
    return (
      <div className="flex flex-col gap-3" data-testid="member-picker" data-settled="false">
        {field}
        <ErrorPanel error={found.error} onRetry={() => void found.refetch()} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="member-picker" data-settled={settled}>
      {field}
      {shown.length === 0 && settled ? (
        query === "" ? (
          <p className="rounded-surface border border-border p-4 text-center text-muted" data-testid={noneTestId}>
            {none}
          </p>
        ) : (
          <p
            className="rounded-surface border border-border p-4 text-center text-muted"
            data-testid="member-picker-empty"
          >
            {texts.noMatch}
          </p>
        )
      ) : (
        shown.length > 0 && (
          <ul
            aria-label={texts.options}
            className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-surface border border-border"
            data-testid="member-options"
          >
            {shown.map((member) => {
              const checked = selected.some((entry) => entry.id === member.id);
              const optionId = `${id}-${member.id}`;
              const lock = lockOf(member) ?? (member.kind === "external" && !externals ? texts.external : null);
              return (
                <li key={member.id} className="flex items-center gap-3 px-3">
                  <Checkbox
                    id={optionId}
                    checked={checked}
                    onCheckedChange={() => onToggle(member)}
                    disabled={disabled || (full && !checked) || (lock !== null && !checked)}
                    aria-describedby={lock === null ? undefined : `${optionId}-lock`}
                    data-testid="member-option"
                    data-member-id={member.id}
                    data-name={member.name}
                    data-locked={lock !== null}
                  />
                  {/* In a narrow list the badges wrap below the name rather than leaving it less than 5rem. */}
                  <label
                    htmlFor={optionId}
                    className="flex min-h-12 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-2"
                  >
                    <Avatar id={member.id} name={member.name} src={member.avatarUrl} size="sm" />
                    <span className="flex min-w-20 flex-1 flex-col" data-testid="member-option-name">
                      <span className="truncate text-label">{member.name}</span>
                      {lock !== null && (
                        <span id={`${optionId}-lock`} className="truncate text-caption text-muted">
                          {lock}
                        </span>
                      )}
                    </span>
                    <BotBadge kind={member.kind} />
                    <ExternalMark space={externalSpaceOf(member)} />
                    {member.kind !== "external" && <RoleBadge role={member.role} customRole={member.customRole} />}
                  </label>
                </li>
              );
            })}
          </ul>
        )
      )}
      {found.isFetchNextPageError && <ErrorPanel error={found.error} onRetry={() => void found.fetchNextPage()} />}
      {found.hasNextPage && !found.isFetchNextPageError && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            // Further pages belong to what was asked; whoever is still typing asks anew first.
            disabled={disabled || found.isFetchingNextPage || waiting}
            onClick={() => void found.fetchNextPage()}
            data-testid="member-picker-more"
          >
            {found.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      {(waiting || (found.isFetching && !found.isFetchingNextPage)) && (
        <p role="status" className="text-caption text-muted" data-testid="member-picker-pending">
          {texts.searching}
        </p>
      )}
    </div>
  );
}
