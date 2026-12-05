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
  // Der Channel, dem die Person gerade beitritt oder den sie gerade verlässt.
  joiningId: string | null;
  leavingId: string | null;
  // Etwas läuft oder wartet auf die Rückfrage: Bis dahin sind alle Zeilen gesperrt.
  busy: boolean;
}

// Beitreten und Verlassen aus „Channels durchstöbern“: Nach dem Beitritt öffnet der Channel, nach dem Verlassen bleibt die Übersicht stehen.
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
      // Die Antwort nennt nur das Mitglied; der Channel mit Lesestand kommt neu vom Server und steht dann in der eigenen Liste. Löst das Event zum Beitritt diesen Abruf ab, trägt jener das Ergebnis ein; die Ansicht des Channels wartet darauf.
      await reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
      void queryClient.invalidateQueries(channels);
      await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId } });
    },
    // Meist hat sich am Channel inzwischen etwas geändert: Die Liste zeigt dann den Stand des Servers.
    onError: () => void queryClient.invalidateQueries(channels),
  });

  const departure = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.failed },
    onSuccess: async (_nothing, variables) => {
      dropConversation(queryClient, spaceId, variables.params.path.conversationId);
      // Die Zeile bleibt gesperrt, bis die Übersicht den Channel ohne die Person zeigt. Das Event zum Verlassen löst den Abruf womöglich ab; dann zählt der, der ihm folgt. Gewartet wird nur auf das, was zu sehen ist: Auf alles andere wartet auch der Abruf nicht.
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
        title: texts.confirm.title(channel.name),
        description: texts.confirm[leaveWarning(channel)],
        confirm: texts.confirm.confirm,
        tone: "danger",
      });
      setConfirming(false);
      if (confirmed) {
        departure.mutate(
          { params: { path: path(channel) } },
          { onSuccess: () => toast.success(texts.done(channel.name), { testId: "toast-channel-left" }) },
        );
      }
    },
    joiningId: joining ? (entry.variables?.params.path.conversationId ?? null) : null,
    leavingId: departure.isPending ? (departure.variables?.params.path.conversationId ?? null) : null,
    busy,
  };
}
