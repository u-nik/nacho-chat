import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { withoutGroup } from "@/lib/groups";
import { groupQueries, writeGroupList } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Group, Space } from "@/types";

export interface GroupActions {
  remove: (group: Group) => void;
  busy: boolean;
}

// Deleting a group, after a confirmation. Its token stays text in old messages; whom it mentioned stays mentioned.
export function useGroupActions(space: Space): GroupActions {
  const texts = useMessages().groups.delete;
  const queryClient = useQueryClient();
  const listKey = groupQueries.list(space.id).queryKey;

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/groups/{groupId}", {
    meta: { errorToast: texts.failed },
    onSuccess: (_nothing, variables) => {
      writeGroupList(queryClient, space.id, (list) => withoutGroup(list, variables.params.path.groupId));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  return {
    remove: async (group) => {
      if (removal.isPending) {
        return;
      }
      const confirmed = await alert({
        title: texts.confirm.title(group.handle),
        description: texts.confirm.text,
        confirm: texts.confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId: space.id, groupId: group.id } } },
          { onSuccess: () => toast.success(texts.done(group.handle), { testId: "toast-group-deleted" }) },
        );
      }
    },
    busy: removal.isPending,
  };
}
