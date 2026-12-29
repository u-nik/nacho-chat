import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { withoutCustomEmoji } from "@/lib/custom-emoji";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { useMessages } from "@/messages";
import type { CustomEmoji, Space } from "@/types";

export interface CustomEmojiActions {
  remove: (emoji: CustomEmoji) => void;
  busy: boolean;
}

// Removing an emoji of the Space, after a confirmation. What used it keeps showing it; its name is free again.
export function useCustomEmojiActions(space: Space): CustomEmojiActions {
  const texts = useMessages().customEmoji.remove;
  const queryClient = useQueryClient();
  const listKey = customEmojiQueries.list(space.id).queryKey;

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/emoji/{emojiId}", {
    meta: { errorToast: texts.failed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(listKey, (list) => withoutCustomEmoji(list, variables.params.path.emojiId));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  return {
    remove: async (emoji) => {
      if (removal.isPending) {
        return;
      }
      const confirmed = await alert({
        title: texts.confirm.title({ name: emoji.name }),
        description: texts.confirm.text,
        confirm: texts.confirm.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId: space.id, emojiId: emoji.id } } },
          { onSuccess: () => toast.success(texts.done({ name: emoji.name }), { testId: "toast-emoji-removed" }) },
        );
      }
    },
    busy: removal.isPending,
  };
}
