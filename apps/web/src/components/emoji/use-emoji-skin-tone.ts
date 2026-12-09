import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { ERROR_TOAST_MS } from "@/constants/app";
import { $api } from "@/lib/api/client";
import { skinToneOf } from "@/lib/emoji";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import type { EmojiSkinTone } from "@/types";

interface EmojiSkinToneChoice {
  tone: EmojiSkinTone;
  choose: (tone: EmojiSkinTone) => void;
  pending: boolean;
}

// The skin tone in which emoji are offered: a setting of the account, saved with the profile and the same on all its
// devices.
export function useEmojiSkinTone(): EmojiSkinToneChoice {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const accountKey = accountQueries.current().queryKey;
  const tone = skinToneOf(account);
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/account", {
    meta: { errorToast: messages.emoji.skinTone.failed },
    onSuccess: (saved, variables) => {
      queryClient.setQueryData(accountKey, saved);
      // During a rollout, a pod of the previous release answers without having stored the tone.
      if (skinToneOf(saved) !== variables.body.emojiSkinTone) {
        toast.error(messages.emoji.skinTone.failed, { duration: ERROR_TOAST_MS, testId: "toast-skin-tone-unsaved" });
      }
    },
    // Usually another tab has saved the profile in the meantime: the newer state carries the version the next attempt
    // is based on.
    onError: () => void queryClient.invalidateQueries({ queryKey: accountKey, exact: true }),
  });
  return {
    tone,
    choose: (next) => {
      if (next !== tone && !isPending) {
        mutate({ params: { header: { "If-Match": account.etag } }, body: { emojiSkinTone: next } });
      }
    },
    pending: isPending,
  };
}
