import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { isComposing } from "@/lib/composer";
import { offeredMembers } from "@/lib/participants";
import { memberQueries } from "@/lib/queries/members";
import { stillMatching } from "@/lib/suggestions";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import { RoleBadge } from "./role-badge";

interface MemberPickerProps {
  space: Space;
  // Nur wer dieser Konversation noch nicht angehört.
  outside?: string;
  selected: readonly Member[];
  onToggle: (member: Member) => void;
  // Die Höchstzahl ist erreicht: Niemand lässt sich mehr dazuwählen.
  full?: boolean;
  disabled?: boolean;
  // Was dasteht, wenn ohne Suche niemand zur Wahl steht.
  none: string;
  noneTestId: string;
}

// Eine Auswahl aus den aktiven Mitgliedern des Space, ohne die eigene Person. Gesucht wird auf dem Server, die Liste blättert auf Wunsch weiter: Ein großer Space wird nie ganz geladen. Wer gewählt ist, steht oben, auch wenn die Suche ihn nicht mehr findet.
export function MemberPicker({
  space,
  outside,
  selected,
  onToggle,
  full = false,
  disabled = false,
  none,
  noneTestId,
}: MemberPickerProps) {
  const messages = useMessages();
  const texts = messages.memberPicker;
  const [search, setSearch] = useState("");
  const query = search.trim();
  const id = useId();
  const found = useInfiniteQuery({
    ...memberQueries.choices(space.id, query, outside),
    // Beim Weitertippen bleiben die bisherigen Treffer stehen, soweit sie noch passen, bis die neuen da sind.
    placeholderData: keepPreviousData,
  });
  const loaded = found.data?.pages.flatMap((page) => page.items) ?? [];
  const current = found.isPlaceholderData ? stillMatching(loaded, query) : loaded;
  const shown = [...selected, ...offeredMembers(current, space.membership.memberId, selected)];
  // Die Antwort zur jetzigen Suche ist da.
  const settled = found.isSuccess && !found.isPlaceholderData;

  const field = (
    <Input
      type="search"
      value={search}
      onChange={(event) => setSearch(event.target.value)}
      // Enter gehört hier der Suche: Das Formular um die Auswahl sendet erst sein eigener Knopf ab. Einer Eingabemethode (IME) bleibt ihr Enter.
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
              return (
                <li key={member.id} className="flex items-center gap-3 px-3">
                  <Checkbox
                    id={optionId}
                    checked={checked}
                    onCheckedChange={() => onToggle(member)}
                    disabled={disabled || (full && !checked)}
                    data-testid="member-option"
                    data-member-id={member.id}
                    data-name={member.name}
                  />
                  <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2">
                    <Avatar name={member.name} src={member.avatarUrl} size="sm" />
                    <span className="min-w-0 flex-1 truncate text-label">{member.name}</span>
                    <RoleBadge role={member.role} />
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
            disabled={disabled || found.isFetchingNextPage}
            onClick={() => void found.fetchNextPage()}
            data-testid="member-picker-more"
          >
            {found.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      {found.isFetching && !found.isFetchingNextPage && (
        <p role="status" className="text-caption text-muted" data-testid="member-picker-pending">
          {texts.searching}
        </p>
      )}
    </div>
  );
}
