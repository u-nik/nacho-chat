import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { leaveWarning } from "@/lib/channels";
import { conversationQueries } from "@/lib/queries/conversations";
import { dropConversation, reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

export interface ChannelActions {
  leave: (conversation: Conversation) => void;
  remove: (conversation: Conversation) => void;
  // The person is leaving or deleting the channel right now or has just done so: until the view has switched,
  // everything is disabled and no more requests are made for it.
  departing: boolean;
}

// Leaving and deleting a channel, from the conversation's view. Afterwards the main channel opens.
export function useChannelActions(space: Space): ChannelActions {
  const texts = useMessages().channel;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [departed, setDeparted] = useState(false);
  const spaceId = space.id;
  const slug = space.slug;

  const nameOf = (conversationId: string) => {
    const listed = queryClient
      .getQueryData(conversationQueries.list(spaceId).queryKey)
      ?.items.find((entry) => entry.id === conversationId);
    const known = listed ?? queryClient.getQueryData(conversationQueries.detail(spaceId, conversationId).queryKey);
    return { name: known?.name ?? "" };
  };

  // First switch the view, then forget: as long as the old view is there, nothing in it should reload.
  const depart = async (conversationId: string) => {
    setDeparted(true);
    const list = queryClient.getQueryData(conversationQueries.list(spaceId).queryKey);
    const main = list?.items.find((entry) => entry.isMain && entry.id !== conversationId);
    if (main === undefined) {
      await navigate({ to: "/s/$slug/members", params: { slug }, replace: true });
    } else {
      const params = { slug, conversationId: main.id };
      await navigate({ to: "/s/$slug/c/$conversationId", params, replace: true });
    }
    dropConversation(queryClient, spaceId, conversationId);
  };

  // After an error the view shows the server's state: usually someone else has changed the channel meanwhile.
  const reload = (conversationId: string) => {
    reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
  };

  const departure = $api.useMutation(
    "delete",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}",
    {
      meta: { errorToast: texts.leave.failed },
      onMutate: (variables) => nameOf(variables.params.path.conversationId),
      onSuccess: async (_nothing, variables, context) => {
        await depart(variables.params.path.conversationId);
        toast.success(texts.leave.done({ name: context.name }), { testId: "toast-channel-left" });
      },
      onError: (_error, variables) => reload(variables.params.path.conversationId),
    },
  );

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/conversations/{conversationId}", {
    meta: { errorToast: texts.delete.failed },
    onMutate: (variables) => nameOf(variables.params.path.conversationId),
    onSuccess: async (_nothing, variables, context) => {
      await depart(variables.params.path.conversationId);
      toast.success(texts.delete.done({ name: context.name }), { testId: "toast-channel-deleted" });
    },
    onError: (_error, variables) => reload(variables.params.path.conversationId),
  });

  const departing = departed || departure.isPending || departure.isSuccess || removal.isPending || removal.isSuccess;

  return {
    leave: async (conversation) => {
      if (departing) {
        return;
      }
      const confirm = texts.leave.confirm;
      const confirmed = await alert({
        title: confirm.title({ name: conversation.name }),
        description: confirm[leaveWarning(conversation)],
        confirm: confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        const path = { spaceId, conversationId: conversation.id, memberId: space.membership.memberId };
        departure.mutate({ params: { path } });
      }
    },
    remove: async (conversation) => {
      if (departing) {
        return;
      }
      const confirm = texts.delete.confirm;
      const confirmed = await alert({
        title: confirm.title({ name: conversation.name }),
        description: confirm.text({ name: conversation.name }),
        confirm: confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate({ params: { path: { spaceId, conversationId: conversation.id } } });
      }
    },
    departing,
  };
}
