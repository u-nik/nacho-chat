import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, MemberRef, Space } from "@/types";

export interface ChannelMemberActions {
  remove: (member: MemberRef) => void;
  // Adds the members one after another and names who is still to be added: nobody, if it succeeded for all of them.
  add: (memberIds: readonly string[]) => Promise<readonly string[]>;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}";

// Adding and removing in a channel's "Members" dialog. The server decides what is allowed; errors appear as a toast.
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

  const busy = removal.isPending || adding;

  return {
    remove: async (member) => {
      if (busy) {
        return;
      }
      const name = memberLabel(member, messages.members.deletedAccount);
      const confirm = texts.confirmRemove;
      const confirmed = await alert({
        title: confirm.title(name, conversation.name),
        description: conversation.kind === "private" ? confirm.private : confirm.public,
        confirm: confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId, conversationId, memberId: member.id } } },
          { onSuccess: () => toast.success(texts.removed(name), { testId: "toast-channel-member-removed" }) },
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
          await addition.mutateAsync({ params: { path: { spaceId, conversationId, memberId } } });
          left = left.slice(1);
        }
        toast.success(texts.adding.added(memberIds.length), { testId: "toast-channel-members-added" });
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
