import { useQuery } from "@tanstack/react-query";
import { UsersRound } from "lucide-react";
import { useId } from "react";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Checkbox } from "@/components/ui/checkbox";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Group } from "@/types";

interface GroupPickerProps {
  spaceId: string;
  // The IDs of the chosen groups.
  selected: readonly string[];
  onToggle: (group: Group) => void;
  disabled?: boolean;
}

// A choice from the groups of the Space (at most a few hundred, loaded as one list), for "Add" in a channel.
export function GroupPicker({ spaceId, selected, onToggle, disabled = false }: GroupPickerProps) {
  const messages = useMessages();
  const texts = messages.channel.members.adding;
  const id = useId();
  const query = useQuery(groupQueries.list(spaceId));

  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted" data-testid="group-picker-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.isError) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const groups = query.data.items;
  if (groups.length === 0) {
    return (
      <p className="text-caption text-muted" data-testid="group-picker-none">
        {texts.noGroups}
      </p>
    );
  }
  return (
    <ul
      aria-label={texts.groups}
      className="flex max-h-48 flex-col divide-y divide-border overflow-y-auto rounded-surface border border-border"
      data-testid="group-options"
    >
      {groups.map((group) => {
        const optionId = `${id}-${group.id}`;
        return (
          <li key={group.id} className="flex items-center gap-3 px-3">
            <Checkbox
              id={optionId}
              checked={selected.includes(group.id)}
              onCheckedChange={() => onToggle(group)}
              disabled={disabled}
              data-testid="group-option"
              data-group-id={group.id}
              data-handle={group.handle}
            />
            <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2">
              <span className="flex size-8 shrink-0 items-center justify-center">
                <UsersRound aria-hidden="true" className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label">@{group.handle}</span>
                <span className="truncate text-caption text-muted">
                  {group.name} · {messages.groups.count({ count: group.memberCount })}
                </span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
