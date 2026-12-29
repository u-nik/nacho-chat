import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { removeListItem } from "@/lib/lists";
import { botQueries } from "@/lib/queries/bots";
import { memberKeys } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Bot, BotToken, Space } from "@/types";

interface BotActions {
  remove: (bot: Bot) => void;
  revoke: (bot: Bot, token: BotToken) => void;
  // While an action is running, all of them are disabled.
  busy: boolean;
}

// Removing a bot and revoking a token: both end at once what a script can do, so both ask first.
export function useBotActions(space: Space): BotActions {
  const messages = useMessages();
  const texts = messages.integrations;
  const queryClient = useQueryClient();
  const listKey = botQueries.list(space.id).queryKey;
  // After an error the server's state applies: what became of the bot and whether the right to manage bots remains.
  const reloadAfterError = () => {
    void queryClient.invalidateQueries({ queryKey: listKey });
    void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
  };

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/bots/{botId}", {
    meta: { errorToast: texts.remove.failed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(listKey, (list) => removeListItem(list, variables.params.path.botId));
      void queryClient.invalidateQueries({ queryKey: listKey });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
    },
    onError: reloadAfterError,
  });
  const revocation = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/bots/{botId}/tokens/{tokenId}", {
    meta: { errorToast: texts.tokens.revokeFailed },
    onSuccess: (_nothing, variables) => {
      const { botId, tokenId } = variables.params.path;
      const tokensKey = botQueries.tokens(space.id, botId).queryKey;
      queryClient.setQueryData(tokensKey, (list) =>
        list === undefined ? list : { items: list.items.filter((token) => token.id !== tokenId) },
      );
      void queryClient.invalidateQueries({ queryKey: tokensKey });
      toast.success(texts.tokens.revoked, { testId: "toast-token-revoked" });
    },
    onError: (_error, variables) => {
      reloadAfterError();
      const { botId } = variables.params.path;
      void queryClient.invalidateQueries({ queryKey: botQueries.tokens(space.id, botId).queryKey });
    },
  });
  const busy = removal.isPending || revocation.isPending;

  return {
    remove: async (bot) => {
      const confirmed = await alert({
        title: texts.remove.title({ name: bot.name }),
        description: texts.remove.text,
        confirm: texts.remove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId: space.id, botId: bot.id } } },
          { onSuccess: () => toast.success(texts.remove.removed({ name: bot.name }), { testId: "toast-bot-removed" }) },
        );
      }
    },
    revoke: async (bot, token) => {
      const confirmed = await alert({
        title: texts.tokens.confirmRevoke.title({ name: token.name }),
        description: texts.tokens.confirmRevoke.text,
        confirm: texts.tokens.confirmRevoke.confirm,
        tone: "danger",
      });
      if (confirmed) {
        revocation.mutate({ params: { path: { spaceId: space.id, botId: bot.id, tokenId: token.id } } });
      }
    },
    busy,
  };
}
