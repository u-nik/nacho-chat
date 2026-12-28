import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { memberKeys } from "@/lib/queries/members";
import { ROLE_PATH, roleQueries } from "@/lib/queries/roles";
import { spaceQueries } from "@/lib/queries/spaces";
import { memberCountOf, withoutRole } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Space, SpaceRole } from "@/types";
import { useFreshRoles } from "./use-fresh-roles";

interface DeleteRole {
  remove: () => void;
  busy: boolean;
}

// Deletes a role of the Space after asking, with how many people become plain members, and leads back to the list. The
// button goes with the right to delete, also while the question is open: focus then goes to `fallbackFocus`.
export function useDeleteRole(space: Space, role: SpaceRole, fallbackFocus: () => HTMLElement | null): DeleteRole {
  const texts = useMessages().roleEditor.delete;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const freshRoles = useFreshRoles(space.id);
  const listKey = roleQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("delete", ROLE_PATH, {
    meta: { errorToast: texts.failed },
    onSuccess: async () => {
      // Whatever was typed goes with the role: leaving asks nothing.
      await navigate({ to: "/s/$slug/roles", params: { slug: space.slug }, ignoreBlocker: true });
      queryClient.setQueryData(listKey, (list) => withoutRole(list, role.id));
      void queryClient.invalidateQueries({ queryKey: listKey });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      toast.success(texts.done({ name: role.name }), { testId: "toast-role-deleted" });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: listKey });
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });
  // A role that is just being saved has a new version in a moment.
  const saving = useIsMutating({ mutationKey: ["patch", ROLE_PATH] }) > 0;
  const busy = mutation.isPending || mutation.isSuccess || saving;

  return {
    remove: async () => {
      if (busy) {
        return;
      }
      const roles = await freshRoles(texts.failed);
      const count = roles === undefined ? null : memberCountOf(roles, role.id);
      // Without it in the list somebody else was faster: the page says so.
      if (count === null) {
        return;
      }
      const confirmed = await alert({
        title: texts.title({ name: role.name }),
        description: texts.text({ count }),
        confirm: texts.confirm,
        tone: "danger",
        fallbackFocus,
      });
      if (confirmed) {
        // The version on the page: nobody deletes what somebody else has just changed.
        mutation.mutate({
          params: { path: { spaceId: space.id, roleId: role.id }, header: { "If-Match": role.etag } },
        });
      }
    },
    busy,
  };
}
