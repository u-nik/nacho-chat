import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { skinToneOf } from "@/lib/emoji";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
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
  // What the cache held when the choice went out: the response does not replace what arrived after it unseen.
  const stampBefore = useRef("");
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/account", {
    meta: { errorToast: messages.emoji.skinTone.failed },
    onSuccess: (saved) => adoptResponse(queryClient, accountKey, saved, stampBefore.current),
    onError: async (error) => {
      // After an error the profile reloads: the choice may have been saved although its response got lost. If the
      // profile was saved elsewhere in the meantime, the choice stays locked until the newer state is here, with the
      // version the next attempt is based on.
      const reloaded = queryClient.invalidateQueries({ queryKey: accountKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  return {
    tone,
    choose: (next) => {
      if (next !== tone && !isPending) {
        stampBefore.current = cacheStamp(queryClient, accountKey);
        mutate({ params: { header: { "If-Match": account.etag } }, body: { emojiSkinTone: next } });
      }
    },
    pending: isPending,
  };
}
