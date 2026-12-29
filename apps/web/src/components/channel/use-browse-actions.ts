import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { leaveWarning } from "@/lib/channels";
import { conversationKeys } from "@/lib/queries/conversations";
import { dropConversation, reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}";

export interface BrowseActions {
  join: (channel: Conversation) => void;
  leave: (channel: Conversation) => void;
  // The channel that the person is joining or leaving right now.
  joiningId: string | null;
  leavingId: string | null;
  // Something is running or waiting for the confirmation prompt: until then all rows are disabled.
  busy: boolean;
}

// Joining and leaving from "Browse channels": after joining, the channel opens; after leaving, the overview stays.
export function useBrowseActions(space: Space): BrowseActions {
  const messages = useMessages();
  const texts = messages.channel.leave;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const spaceId = space.id;
  const channels = { queryKey: conversationKeys.channels(spaceId) };

  const entry = $api.useMutation("put", MEMBER_PATH, {
    meta: { errorToast: messages.conversation.join.failed },
    onSuccess: async (_member, variables) => {
      const { conversationId } = variables.params.path;
      // The response names only the member; the channel with its read state comes fresh from the server and then
      // appears in the person's list. If the join event supersedes this fetch, the one that replaces it enters the
      // result; the channel's view waits for it.
      await reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
      void queryClient.invalidateQueries(channels);
      await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId } });
    },
    // Usually something about the channel has changed meanwhile: the list then shows the server's state.
    onError: () => void queryClient.invalidateQueries(channels),
  });

  const departure = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.failed },
    onSuccess: async (_nothing, variables) => {
      dropConversation(queryClient, spaceId, variables.params.path.conversationId);
      // The row stays disabled until the overview shows the channel without the person. The leave event may supersede
      // the fetch; then the one that follows it counts. Only what is visible is waited for: the fetch does not wait for
      // anything else either.
      const shown = { ...channels, type: "active" as const };
      do {
        await queryClient.refetchQueries(shown, { cancelRefetch: false });
      } while (queryClient.isFetching(shown) > 0);
    },
    onError: () => void queryClient.invalidateQueries(channels),
  });

  const joining = entry.isPending || entry.isSuccess;
  const busy = joining || departure.isPending || confirming;
  const path = (channel: Conversation) => ({
    spaceId,
    conversationId: channel.id,
    memberId: space.membership.memberId,
  });

  return {
    join: (channel) => {
      if (!busy) {
        entry.mutate({ params: { path: path(channel) } });
      }
    },
    leave: async (channel) => {
      if (busy) {
        return;
      }
      setConfirming(true);
      const confirmed = await alert({
        title: texts.confirm.title({ name: channel.name }),
        description: texts.confirm[leaveWarning(channel)],
        confirm: texts.confirm.confirm,
        tone: "danger",
      });
      setConfirming(false);
      if (confirmed) {
        departure.mutate(
          { params: { path: path(channel) } },
          { onSuccess: () => toast.success(texts.done({ name: channel.name }), { testId: "toast-channel-left" }) },
        );
      }
    },
    joiningId: joining ? (entry.variables?.params.path.conversationId ?? null) : null,
    leavingId: departure.isPending ? (departure.variables?.params.path.conversationId ?? null) : null,
    busy,
  };
}
