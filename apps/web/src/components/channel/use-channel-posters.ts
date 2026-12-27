import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Member, Space } from "@/types";

const POSTING_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}/posting";

export interface ChannelPosters {
  // Whom the person is choosing to add; null: they are not choosing.
  chosen: readonly Member[] | null;
  choose: (chosen: readonly Member[] | null) => void;
  // Names everybody chosen, one after another, and says whether that worked; whoever could not be named stays chosen.
  add: () => Promise<boolean>;
  adding: boolean;
  remove: (memberId: string) => void;
  // While a change is on its way, everything here is disabled.
  busy: boolean;
}

// Whom a channel names as those who may post in it (3.5). Naming holds at once and is no part of the form around it.
// The server decides who may name; errors appear as a toast.
export function useChannelPosters(space: Space, conversation: Conversation): ChannelPosters {
  const texts = useMessages().channel.posters;
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const conversationId = conversation.id;
  const [chosen, setChosen] = useState<readonly Member[] | null>(null);
  const [adding, setAdding] = useState(false);
  // With the channel its lists of members reload, this one included; after an error they show the server's state.
  const reload = () => reloadConversation(queryClient, spaceId, conversationId).catch(() => null);

  const naming = $api.useMutation("put", POSTING_PATH, { meta: { errorToast: texts.adding.failed } });
  const removal = $api.useMutation("delete", POSTING_PATH, {
    meta: { errorToast: texts.removeFailed },
    onSettled: reload,
  });
  const busy = adding || removal.isPending;

  const add = async (): Promise<boolean> => {
    if (busy || chosen === null) {
      return false;
    }
    setAdding(true);
    let left = chosen;
    try {
      for (const member of chosen) {
        await naming.mutateAsync({ params: { path: { spaceId, conversationId, memberId: member.id } } });
        left = left.slice(1);
      }
      setChosen(null);
      return true;
    } catch (error) {
      // The mutation's toast reports it. Whoever has left the channel in the meantime drops out of the selection:
      // otherwise every new attempt would fail on them.
      setChosen(hasErrorCode(error, "not_found") ? left.slice(1) : left);
      return false;
    } finally {
      await reload();
      setAdding(false);
    }
  };

  return {
    chosen,
    choose: setChosen,
    add,
    adding,
    remove: (memberId) => {
      if (!busy) {
        removal.mutate({ params: { path: { spaceId, conversationId, memberId } } });
      }
    },
    busy,
  };
}
