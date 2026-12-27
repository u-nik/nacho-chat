import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";
import type { Permission, SpaceRoleList } from "@/types";
import { useFreshRoles } from "./use-fresh-roles";

interface Taking {
  // The name of the role.
  name: string;
  permissions: readonly Permission[];
  // How many people lose them, from the roles as they are now.
  affected: (roles: SpaceRoleList) => number;
}

// Asks before people lose what their role allowed, and says how many they are. True: nobody loses anything, or the person
// goes on.
export function useConfirmTake(spaceId: string): (taking: Taking) => Promise<boolean> {
  const messages = useMessages();
  const texts = messages.roleEditor;
  const freshRoles = useFreshRoles(spaceId);
  return async ({ name, permissions, affected }) => {
    if (permissions.length === 0) {
      return true;
    }
    const roles = await freshRoles(texts.saveFailed);
    if (roles === undefined) {
      return false;
    }
    const count = affected(roles);
    if (count === 0) {
      return true;
    }
    return alert({
      title: texts.confirmTake.title(name),
      description: texts.confirmTake.text(
        count,
        permissions.map((permission) => messages.permissions.texts[permission].label),
      ),
      confirm: texts.confirmTake.confirm,
      tone: "danger",
    });
  };
}
