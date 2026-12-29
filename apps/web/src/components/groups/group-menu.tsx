import { Ellipsis, PenLine, Trash2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { Group } from "@/types";

interface GroupMenuProps {
  group: Group;
  disabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

// The menu of a group for whoever manages it: edit and delete.
export function GroupMenu({ group, disabled, onEdit, onDelete }: GroupMenuProps) {
  const texts = useMessages().groups;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.actionsFor({ handle: group.handle })}
        disabled={disabled}
        className={buttonVariants({ variant: "ghost", size: "icon" })}
        data-testid="group-menu"
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="group-menu-content">
        <DropdownMenuItem onSelect={onEdit} data-testid="group-edit">
          <PenLine aria-hidden="true" />
          {texts.edit.open}
        </DropdownMenuItem>
        <DropdownMenuItem variant="danger" onSelect={onDelete} data-testid="group-delete">
          <Trash2 aria-hidden="true" />
          {texts.delete.open}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
