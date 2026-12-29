import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { withMemberCount } from "@/lib/groups";
import { memberLabel } from "@/lib/members";
import { writeKeepingStale } from "@/lib/queries/changes";
import { groupKeys, groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Group, MemberRef, Space } from "@/types";

export interface GroupMemberActions {
  remove: (member: MemberRef) => void;
  // Adds the members one after another and names who is still to be added: nobody, if it succeeded for all of them.
  add: (memberIds: readonly string[]) => Promise<readonly string[]>;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/groups/{groupId}/members/{memberId}";

// Adding and removing in a group's "Members" dialog. The server decides what is allowed; errors appear as a toast.
export function useGroupMemberActions(space: Space, group: Group): GroupMemberActions {
  const messages = useMessages();
  const texts = messages.groups.members;
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const spaceId = space.id;
  const groupId = group.id;
  const membersKey = groupQueries.members(spaceId, groupId).queryKey;
  const listKey = groupQueries.list(spaceId).queryKey;

  // The members and the count of the list reload from the server: after an error they show its state.
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: groupKeys.membersOf(spaceId, groupId) });
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
  };

  const removal = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.removeFailed },
    onSuccess: (_nothing, variables) => {
      const { memberId } = variables.params.path;
      queryClient.setQueryData(membersKey, (list) =>
        list === undefined
          ? list
          : {
              ...list,
              pages: list.pages.map((page) => ({
                ...page,
                items: page.items.filter((entry) => entry.member.id !== memberId),
              })),
            },
      );
      reload();
    },
    onError: reload,
  });

  const addition = $api.useMutation("put", MEMBER_PATH, {
    meta: {
      errorToast: texts.adding.failed,
      errorTexts: { limit_reached: texts.limitReached({ max: LIMITS.membersPerGroup }) },
    },
    onSuccess: (added) => {
      // Whoever is newly added appears at the top at once; they get their place by name with the reload.
      queryClient.setQueryData(membersKey, (list) => {
        const known = list?.pages.some((page) => page.items.some((entry) => entry.member.id === added.member.id));
        if (list === undefined || known !== false) {
          return list;
        }
        return {
          ...list,
          pages: list.pages.map((page, index) => (index === 0 ? { ...page, items: [added, ...page.items] } : page)),
        };
      });
      // The groups' "outdated" mark decides how a new message counts (applyMessage): it stays until they reload.
      writeKeepingStale(queryClient, listKey, () =>
        queryClient.setQueryData(listKey, (list) => withMemberCount(list, groupId, 1)),
      );
    },
  });

  const busy = removal.isPending || adding;

  return {
    remove: async (member) => {
      if (busy) {
        return;
      }
      const name = memberLabel(member, messages.members.deletedAccount);
      const confirmed = await alert({
        title: texts.confirmRemove.title({ name, handle: group.handle }),
        description: texts.confirmRemove.description,
        confirm: texts.confirmRemove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId, groupId, memberId: member.id } } },
          { onSuccess: () => toast.success(texts.removed({ name }), { testId: "toast-group-member-removed" }) },
        );
      }
    },
    add: async (memberIds) => {
      if (busy) {
        return memberIds;
      }
      setAdding(true);
      let left = memberIds;
      try {
        for (const memberId of memberIds) {
          await addition.mutateAsync({ params: { path: { spaceId, groupId, memberId } } });
          left = left.slice(1);
        }
        toast.success(texts.adding.added({ count: memberIds.length }), { testId: "toast-group-members-added" });
        return [];
      } catch (error) {
        // The mutation's toast reports the error; whoever is already added appears in the list after the reload.
        // Whoever the server does not know, because they are no longer active, drops out of the selection: otherwise
        // every new attempt would fail on them.
        return hasErrorCode(error, "not_found") ? left.slice(1) : left;
      } finally {
        reload();
        setAdding(false);
      }
    },
    busy,
  };
}
