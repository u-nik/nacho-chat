import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { accountQueries } from "@/lib/queries/account";
import { reloadAvatars } from "@/lib/queries/avatars";
import { useMessages } from "@/messages";
import type { Account } from "@/types";

// Das Bild des eigenen Accounts wählen oder entfernen; die Antwort ist das Profil mit der neuen Adresse.
export function useAvatarControl(): PictureControl {
  const queryClient = useQueryClient();
  const texts = useMessages().picture;
  const accountKey = accountQueries.current().queryKey;

  const changed = (saved: Account, text: string, testId: string) => {
    queryClient.setQueryData(accountKey, saved);
    // Das Bild steht in Mitgliederlisten, Verläufen, Threads und Reaktionen aller Spaces: Neu lädt, was davon zu sehen ist, und der Rest beim nächsten Öffnen.
    reloadAvatars(queryClient);
    toast.success(text, { testId });
  };
  // Hat sich das Profil inzwischen anders geändert, zeigt die Seite den Stand des Servers.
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
