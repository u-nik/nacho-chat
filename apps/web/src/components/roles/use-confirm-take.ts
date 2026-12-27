import { useRef } from "react";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";
import type { Permission, SpaceRoleList } from "@/types";
import { useFreshRoles } from "./use-fresh-roles";

interface Taking {
  // The name of the role.
  name: string;
  // What the input takes away at the moment: it can go on until the dialog is open.
  permissions: () => readonly Permission[];
  // How many people lose these, from the roles as they are now.
  affected: (roles: SpaceRoleList, permissions: readonly Permission[]) => number;
}

// Asks before people lose what their role allowed, and says how many they are. True: nobody loses anything, or the person
// goes on. Once at a time: another attempt to save meanwhile does nothing.
export function useConfirmTake(spaceId: string): (taking: Taking) => Promise<boolean> {
  const messages = useMessages();
  const texts = messages.roleEditor;
  const freshRoles = useFreshRoles(spaceId);
  const asking = useRef(false);
  const ask = async ({ name, permissions, affected }: Taking): Promise<boolean> => {
    if (permissions().length === 0) {
      return true;
    }
    const roles = await freshRoles(texts.saveFailed);
    if (roles === undefined) {
      return false;
    }
    const taken = permissions();
    const count = taken.length === 0 ? 0 : affected(roles, taken);
    if (count === 0) {
      return true;
    }
    return alert({
      title: texts.confirmTake.title(name),
      description: texts.confirmTake.text(
        count,
        taken.map((permission) => messages.permissions.texts[permission].label),
      ),
      confirm: texts.confirmTake.confirm,
      tone: "danger",
    });
  };
  return async (taking) => {
    if (asking.current) {
      return false;
    }
    asking.current = true;
    try {
      return await ask(taking);
    } finally {
      asking.current = false;
    }
  };
}
