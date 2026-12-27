import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";
import { useDeleteRole } from "./use-delete-role";

export function DeleteRole({ space, role }: { space: Space; role: SpaceRole }) {
  const texts = useMessages().roleEditor.delete;
  const { remove, busy } = useDeleteRole(space, role);
  return (
    <Button variant="dangerGhost" disabled={busy} aria-busy={busy} onClick={remove} data-testid="role-delete">
      <Trash2 aria-hidden="true" />
      {texts.action}
    </Button>
  );
}
