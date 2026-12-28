import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { sharedChannelKeys, sharedChannelQueries } from "@/lib/queries/shared-channels";
import { adoptConversation, reloadConversation } from "@/lib/queries/sync";
import type { SharingOffer } from "@/lib/shared-channels";
import { useMessages } from "@/messages";
import type { ChannelInvitation, Conversation, Space } from "@/types";

const CHANNEL_INVITATIONS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/channel-invitations";
const INVITATION_PATH = "/api/v1/spaces/{spaceId}/channel-invitations/{invitationId}";
const SHARED_PATH = "/api/v1/spaces/{spaceId}/shared-channels/{conversationId}";

export interface ChannelSharing {
  // The channel's open invitation, if any; loaded only while the channel can be shared.
  open: readonly ChannelInvitation[];
  loading: boolean;
  // Why the open invitation did not load; null otherwise.
  loadError: unknown;
  // The invitation just created, with its link: only the response to the creation carries it.
  created: ChannelInvitation | null;
  // The link is neither copied nor confirmed yet: closing the dialog asks first (the form reports it).
  unconfirmed: boolean;
  confirmCopied: () => void;
  dismiss: () => void;
  create: () => void;
  revoke: (invitation: ChannelInvitation) => void;
  end: () => void;
  busy: boolean;
  // Why the last attempt to create a link failed; null otherwise.
  error: unknown;
}

// Sharing a channel with another Space (3.27), in its settings: an invitation link for one use while it is not shared,
// ending the connection while it is. The server decides what is allowed; after an error, what it knows reloads.
export function useChannelSharing(space: Space, conversation: Conversation, offer: SharingOffer): ChannelSharing {
  const messages = useMessages();
  const texts = messages.channel.sharing;
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const conversationId = conversation.id;
  const listOptions = sharedChannelQueries.channelInvitations(spaceId, conversationId);
  const invitations = useQuery({ ...listOptions, enabled: offer === "invite" });
  const [created, setCreated] = useState<ChannelInvitation | null>(null);
  const [copied, setCopied] = useState(false);

  // What the administration shows of the Space's shared channels and invitations follows.
  const reloadLists = () => {
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.invitationsOf(spaceId) });
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.channelInvitationsOf(spaceId) });
    void queryClient.invalidateQueries({ queryKey: sharedChannelKeys.listOf(spaceId) });
  };
  // Usually somebody else changed the channel meanwhile: shared it, archived it, made it the main channel.
  const reloadChannel = () => {
    reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
  };

  const creation = $api.useMutation("post", CHANNEL_INVITATIONS_PATH, {
    onSuccess: (invitation) => {
      // A channel has at most one open invitation: the new one replaces the previous one. Its link stays out of the
      // cache.
      queryClient.setQueryData(listOptions.queryKey, { items: [{ ...invitation, url: null }] });
      setCreated(invitation);
      setCopied(false);
      reloadLists();
    },
    onError: () => {
      reloadLists();
      reloadChannel();
    },
  });

  const revocation = $api.useMutation("delete", INVITATION_PATH, {
    meta: { errorToast: texts.revokeFailed },
    onSuccess: (_nothing, variables) => {
      const { invitationId } = variables.params.path;
      queryClient.setQueryData(listOptions.queryKey, (list) =>
        list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== invitationId) },
      );
      setCreated((current) => (current?.id === invitationId ? null : current));
      reloadLists();
      toast.success(texts.revoked, { testId: "toast-channel-invitation-revoked" });
    },
    onError: reloadLists,
  });

  const ending = $api.useMutation("delete", SHARED_PATH, {
    meta: { errorToast: texts.endFailed },
    onSuccess: () => {
      // The answer carries nothing: the channel shows at once that it is no longer shared, and its state reloads.
      adoptConversation(queryClient, spaceId, { ...conversation, shared: null });
      reloadChannel();
      reloadLists();
      toast.success(texts.ended({ name: conversation.name }), { testId: "toast-channel-unshared" });
    },
    onError: () => {
      reloadChannel();
      reloadLists();
    },
  });

  const busy = creation.isPending || revocation.isPending || ending.isPending;
  // Once the channel is shared (the other Space accepted meanwhile), the link is used up and holds nothing back.
  const unconfirmed = created !== null && !copied && offer === "invite";

  return {
    open: invitations.data?.items ?? [],
    loading: invitations.isPending && invitations.fetchStatus !== "idle",
    loadError: invitations.isError ? invitations.error : null,
    created,
    unconfirmed,
    confirmCopied: () => setCopied(true),
    dismiss: () => setCreated(null),
    create: () => {
      if (busy) {
        return;
      }
      creation.mutate({ params: { path: { spaceId, conversationId } } });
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
    end: async () => {
      const shared = conversation.shared;
      if (busy || shared == null) {
        return;
      }
      const { title, text, confirm } = texts.confirmEnd;
      if (
        await alert({
          title: title({ name: conversation.name, space: shared.spaceName }),
          description: text,
          confirm,
          tone: "danger",
        })
      ) {
        ending.mutate({ params: { path: { spaceId, conversationId } } });
      }
    },
    busy,
    error: creation.isError ? creation.error : null,
  };
}
