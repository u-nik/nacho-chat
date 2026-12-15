import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { replaceListItem } from "@/lib/lists";
import { botQueries } from "@/lib/queries/bots";
import { memberKeys } from "@/lib/queries/members";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";

// Choose or remove the picture of a bot. Its ETag stays as it is: an open form of the bot runs into no conflict.
export function useBotPictureControl(space: Space, bot: Bot): PictureControl {
  const queryClient = useQueryClient();
  const messages = useMessages();
  const texts = messages.picture;
  const listKey = botQueries.list(space.id).queryKey;
  const path = { params: { path: { spaceId: space.id, botId: bot.id } } };

  const changed = (saved: Bot, text: string, testId: string) => {
    queryClient.setQueryData(listKey, (list) => replaceListItem(list, saved));
    // The picture shows wherever the bot appears as a member.
    void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
    toast.success(text, { testId });
  };
  const failed = () => void queryClient.invalidateQueries({ queryKey: listKey });

  const upload = $api.useMutation("put", "/api/v1/spaces/{spaceId}/bots/{botId}/picture", {
    onSuccess: (saved) => changed(saved, texts.saved, "toast-picture-saved"),
    onError: failed,
  });
  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/bots/{botId}/picture", {
    onSuccess: (saved) => changed(saved, texts.removed, "toast-picture-removed"),
    onError: failed,
  });

  return usePictureControl({
    send: (picture) => upload.mutate({ ...path, ...pictureBody(picture) }),
    remove: () => removal.mutate(path),
    removal: { ...texts.confirmRemove.bot, confirm: texts.confirmRemove.confirm },
    pending: upload.isPending || removal.isPending,
    error: upload.error ?? removal.error,
    reset: () => {
      upload.reset();
      removal.reset();
    },
  });
}
