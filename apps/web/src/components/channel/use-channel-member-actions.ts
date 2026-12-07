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
  // Fügt die Mitglieder nacheinander hinzu und nennt, wer noch hinzukommen soll: niemand, wenn es bei allen gelang.
  add: (memberIds: readonly string[]) => Promise<readonly string[]>;
  // Solange eine Aktion läuft, sind alle Zeilen gesperrt.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}";

// Hinzufügen und Herausnehmen im Dialog „Mitglieder“ eines Channels. Was erlaubt ist, entscheidet der Server; Fehler erscheinen als Toast.
export function useChannelMemberActions(space: Space, conversation: Conversation): ChannelMemberActions {
  const messages = useMessages();
  const texts = messages.channel.members;
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const spaceId = space.id;
  const conversationId = conversation.id;
  const membersKey = conversationQueries.members(spaceId, conversationId).queryKey;

  // Holt den Channel mit seiner Zahl der Mitglieder neu und damit auch ihre Liste; nach einem Fehler zeigt beides den Stand des Servers.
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
      // Wer neu dabei ist, steht sofort oben; seinen Platz nach dem Namen bekommt er mit dem Nachladen.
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
        // Den Fehler meldet der Toast der Mutation; wer schon hinzugefügt ist, steht nach dem Neuladen in der Liste. Wen der Server nicht kennt, weil er inzwischen nicht mehr aktiv ist, fällt aus der Auswahl: Jeder neue Versuch scheiterte sonst an ihm.
        return hasErrorCode(error, "not_found") ? left.slice(1) : left;
      } finally {
        reload();
        setAdding(false);
      }
    },
    busy,
  };
}
