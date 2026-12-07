import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { accountQueries } from "@/lib/queries/account";
import { reloadAvatars } from "@/lib/queries/avatars";
import { useMessages } from "@/messages";
import type { Account } from "@/types";

// Choose or remove the picture of the person's own account; the response is the profile with the new address.
export function useAvatarControl(): PictureControl {
  const queryClient = useQueryClient();
  const texts = useMessages().picture;
  const accountKey = accountQueries.current().queryKey;

  const changed = (saved: Account, text: string, testId: string) => {
    queryClient.setQueryData(accountKey, saved);
    // The picture appears in member lists, histories, threads and reactions of all Spaces: whatever of it is visible
    // reloads now, and the rest the next time it opens.
    reloadAvatars(queryClient);
    toast.success(text, { testId });
  };
  // If the profile has meanwhile changed in another way, the page shows the server's state.
  const failed = () => void queryClient.invalidateQueries({ queryKey: accountKey });

  const upload = $api.useMutation("put", "/api/v1/account/avatar", {
    onSuccess: (saved) => changed(saved, texts.saved, "toast-picture-saved"),
    onError: failed,
  });
  const removal = $api.useMutation("delete", "/api/v1/account/avatar", {
    onSuccess: (saved) => changed(saved, texts.removed, "toast-picture-removed"),
    onError: failed,
  });

  return usePictureControl({
    send: (picture) => upload.mutate(pictureBody(picture)),
    remove: () => removal.mutate({}),
    removal: { ...texts.confirmRemove.avatar, confirm: texts.confirmRemove.confirm },
    pending: upload.isPending || removal.isPending,
    error: upload.error ?? removal.error,
    reset: () => {
      upload.reset();
      removal.reset();
    },
  });
}
