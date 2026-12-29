import { UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Group } from "@/types";
import { GroupMenu } from "./group-menu";

interface GroupRowProps {
  group: Group;
  // Whether the person may change and delete the group.
  manages: boolean;
  busy: boolean;
  onMembers: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

// A group in the list: its handle, name, description and active members; its members for everyone, its menu for whoever
// manages it.
export function GroupRow({ group, manages, busy, onMembers, onEdit, onDelete }: GroupRowProps) {
  const texts = useMessages().groups;
  return (
    <li
      className="flex items-start gap-3 px-4 py-3"
      data-testid="group-row"
      data-group-id={group.id}
      data-handle={group.handle}
      data-member-count={group.memberCount}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised">
        <UsersRound aria-hidden="true" className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label">
          <span className="truncate" data-testid="group-handle">
            @{group.handle}
          </span>
          <span className="truncate text-caption text-muted" data-testid="group-name">
            {group.name}
          </span>
        </p>
        {group.description !== "" && (
          <p className="text-caption whitespace-pre-wrap text-muted wrap-anywhere" data-testid="group-description">
            {group.description}
          </p>
        )}
        <p className="text-caption text-muted" data-testid="group-count">
          {texts.count({ count: group.memberCount })}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={onMembers} data-testid="group-members-open">
        {texts.members.open}
      </Button>
      <div className="flex size-8 shrink-0 items-center justify-center">
        {manages && <GroupMenu group={group} disabled={busy} onEdit={onEdit} onDelete={onDelete} />}
      </div>
    </li>
  );
}
