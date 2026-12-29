import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { sharedChannelKeys, sharedChannelQueries } from "@/lib/queries/shared-channels";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { ChannelInvitation, SharedChannel, Space } from "@/types";

interface SharedChannelActions {
  end: (channel: SharedChannel) => void;
  revoke: (invitation: ChannelInvitation) => void;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

// Ending a channel's sharing and revoking an invitation from the Space's administration (3.27). The server decides what
// is allowed; after an error both lists show its state.
export function useSharedChannelActions(space: Space): SharedChannelActions {
  const texts = useMessages().channel.sharing;
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const listKey = sharedChannelQueries.list(spaceId).queryKey;
  const invitationsKey = sharedChannelQueries.invitations(spaceId).queryKey;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.listOf(spaceId) });
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.invitationsOf(spaceId) });
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.channelInvitationsOf(spaceId) });
  };

  const ending = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/shared-channels/{conversationId}", {
    meta: { errorToast: texts.endFailed },
    onSuccess: (_nothing, variables) => {
      const { conversationId } = variables.params.path;
      queryClient.setQueryData(listKey, (list) =>
        list === undefined
          ? list
          : { ...list, items: list.items.filter((entry) => entry.conversationId !== conversationId) },
      );
      reload();
      // The channel no longer carries the mark of the connection.
      reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
    },
    onError: reload,
  });

  const revocation = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/channel-invitations/{invitationId}", {
    meta: { errorToast: texts.revokeFailed },
    onSuccess: (_nothing, variables) => {
      const { invitationId } = variables.params.path;
      queryClient.setQueryData(invitationsKey, (list) =>
        list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== invitationId) },
      );
      reload();
      toast.success(texts.revoked, { testId: "toast-channel-invitation-revoked" });
    },
    onError: reload,
  });

  const busy = ending.isPending || revocation.isPending;

  return {
    end: async (channel) => {
      if (busy) {
        return;
      }
      const { title, text, confirm } = texts.confirmEnd;
      const confirmed = await alert({
        title: title({ name: channel.name, space: channel.spaceName }),
        description: text,
        confirm,
        tone: "danger",
      });
      if (confirmed) {
        ending.mutate(
          { params: { path: { spaceId, conversationId: channel.conversationId } } },
          { onSuccess: () => toast.success(texts.ended({ name: channel.name }), { testId: "toast-channel-unshared" }) },
        );
      }
    },
    revoke: async (invitation) => {
      if (busy) {
        return;
      }
      const { title, text, confirm } = texts.confirmRevoke;
      if (await alert({ title, description: text, confirm, tone: "danger" })) {
        revocation.mutate({ params: { path: { spaceId, invitationId: invitation.id } } });
      }
    },
    busy,
  };
}
