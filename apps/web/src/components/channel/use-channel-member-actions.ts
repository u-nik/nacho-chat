import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberKeys } from "@/lib/queries/members";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, MemberRef, Space } from "@/types";

// What "Add" still has to add after an attempt: nothing, if it succeeded for everything.
export interface StillToAdd {
  memberIds: readonly string[];
  groupIds: readonly string[];
}

export interface ChannelMemberActions {
  remove: (member: MemberRef) => void;
  // Adds the active members of the groups, then the members, one after another, and names what is still to be added.
  add: (memberIds: readonly string[], groupIds: readonly string[]) => Promise<StillToAdd>;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

const MEMBERS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members";
const MEMBER_PATH = `${MEMBERS_PATH}/{memberId}` as const;

// Adding and removing on the tab "Members" of a channel's dialog. The server decides what is allowed; errors appear as a toast.
export function useChannelMemberActions(space: Space, conversation: Conversation): ChannelMemberActions {
  const messages = useMessages();
  const texts = messages.channel.members;
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const spaceId = space.id;
  const conversationId = conversation.id;
  const membersKey = conversationQueries.members(spaceId, conversationId).queryKey;

  // Fetches the channel with its member count again, and with it their list; after an error both show the server's
  // state.
  const reload = () => {
    reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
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
    meta: { errorToast: texts.adding.failed },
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
    },
  });

  // A group's members join the channel once (3.21); the list reloads afterwards.
  const groupAddition = $api.useMutation("post", MEMBERS_PATH, { meta: { errorToast: texts.adding.failed } });

  const busy = removal.isPending || adding;

  return {
    remove: async (member) => {
      if (busy) {
        return;
      }
      const name = memberLabel(member, messages.members.deletedAccount);
      const confirm = texts.confirmRemove;
      const confirmed = await alert({
        title: confirm.title({ name, channel: conversation.name }),
        description: conversation.kind === "private" ? confirm.private : confirm.public,
        confirm: confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId, conversationId, memberId: member.id } } },
          { onSuccess: () => toast.success(texts.removed({ name }), { testId: "toast-channel-member-removed" }) },
        );
      }
    },
    add: async (memberIds, groupIds) => {
      if (busy) {
        return { memberIds, groupIds };
      }
      setAdding(true);
      let groupsLeft = groupIds;
      let left = memberIds;
      let added = 0;
      try {
        for (const groupId of groupIds) {
          const result = await groupAddition.mutateAsync({
            params: { path: { spaceId, conversationId } },
            body: { groupId },
          });
          added += result.added;
          groupsLeft = groupsLeft.slice(1);
        }
        for (const memberId of memberIds) {
          await addition.mutateAsync({ params: { path: { spaceId, conversationId, memberId } } });
          added += 1;
          left = left.slice(1);
        }
        toast.success(texts.adding.added({ count: added }), { testId: "toast-channel-members-added" });
        return { memberIds: [], groupIds: [] };
      } catch (error) {
        // The mutation's toast reports the error; whoever is already added appears in the list after the reload.
        // Whoever the server does not know, because they are no longer active, drops out of the selection, as does a
        // group that no longer exists, and so does whoever takes part in a shared channel through the other Space
        // (3.27): otherwise every new attempt would fail on them.
        const gone = hasErrorCode(error, "not_found") || hasErrorCode(error, "member_of_other_space");
        if (groupsLeft.length > 0) {
          return { memberIds: left, groupIds: gone ? groupsLeft.slice(1) : groupsLeft };
        }
        return { memberIds: gone ? left.slice(1) : left, groupIds: [] };
      } finally {
        reload();
        // Whom "Add" offers changes with every group that joined.
        void queryClient.invalidateQueries({ queryKey: memberKeys.outside(spaceId, conversationId) });
        setAdding(false);
      }
    },
    busy,
  };
}
