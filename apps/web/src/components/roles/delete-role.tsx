import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";
import { useDeleteRole } from "./use-delete-role";

interface DeleteRoleProps {
  space: Space;
  role: SpaceRole;
  // Where focus goes from the question if the button is gone by then.
  fallbackFocus: () => HTMLElement | null;
}

export function DeleteRole({ space, role, fallbackFocus }: DeleteRoleProps) {
  const texts = useMessages().roleEditor.delete;
  const { remove, busy } = useDeleteRole(space, role, fallbackFocus);
  return (
    <Button variant="dangerGhost" disabled={busy} aria-busy={busy} onClick={remove} data-testid="role-delete">
      <Trash2 aria-hidden="true" />
      {texts.action}
    </Button>
  );
}
