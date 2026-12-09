import { useQueryClient } from "@tanstack/react-query";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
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
    onSuccess: (saved) => {
      queryClient.setQueryData(accountKey, saved);
    },
    onError: async (error) => {
      // The profile was saved elsewhere in the meantime: the choice stays locked until the newer state is here, with
      // the version the next attempt is based on.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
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
