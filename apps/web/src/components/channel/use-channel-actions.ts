import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { conversationQueries } from "@/lib/queries/conversations";
import { dropConversation, reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

export interface ChannelActions {
  leave: (conversation: Conversation) => void;
  remove: (conversation: Conversation) => void;
  // Die Person hat sich auf anderem Weg aus dem Channel genommen, etwa ihn privat gemacht, ohne ihm anzugehören.
  depart: (conversationId: string) => Promise<void>;
  // Die Person verlässt oder löscht den Channel gerade oder hat es eben getan: Bis die Ansicht gewechselt hat, ist alles gesperrt, und niemand fragt mehr nach ihm.
  departing: boolean;
}

// Verlassen und Löschen eines Channels, von der Ansicht der Konversation aus. Danach geht es in den Haupt-Channel.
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

  // Erst die Ansicht wechseln, dann vergessen: Solange die alte Ansicht steht, soll nichts an ihr nachladen.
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

  // Nach einem Fehler zeigt die Ansicht den Stand des Servers: Meist hat jemand anderes den Channel inzwischen geändert.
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
        toast.success(texts.leave.done(context.name), { testId: "toast-channel-left" });
      },
      onError: (_error, variables) => reload(variables.params.path.conversationId),
    },
  );

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/conversations/{conversationId}", {
    meta: { errorToast: texts.delete.failed },
    onMutate: (variables) => nameOf(variables.params.path.conversationId),
    onSuccess: async (_nothing, variables, context) => {
      await depart(variables.params.path.conversationId);
      toast.success(texts.delete.done(context.name), { testId: "toast-channel-deleted" });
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
      const closed = conversation.kind === "private";
      const description =
        closed && conversation.memberCount <= 1
          ? confirm.last
          : closed
            ? confirm.private
            : conversation.archivedAt !== null
              ? confirm.archived
              : confirm.public;
      const confirmed = await alert({
        title: confirm.title(conversation.name),
        description,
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
        title: confirm.title(conversation.name),
        description: confirm.text(conversation.name),
        confirm: confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate({ params: { path: { spaceId, conversationId: conversation.id } } });
      }
    },
    depart,
    departing,
  };
}
