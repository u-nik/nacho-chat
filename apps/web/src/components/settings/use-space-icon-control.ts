import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
import { withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Das Bild als Icon eines Space wählen oder entfernen. Der ETag des Space bleibt dabei, wie er ist: Ein offenes Formular der Einstellungen gerät dadurch nicht in Konflikt.
export function useSpaceIconControl(spaceId: string): PictureControl {
  const queryClient = useQueryClient();
  const texts = useMessages().picture;
  const detail = spaceQueries.detail(spaceId);
  const path = { params: { path: { spaceId } } };

  const changed = (saved: Space, text: string, testId: string) => {
    queryClient.setQueryData(detail.queryKey, saved);
    // Das Icon steht auch in der Liste der Spaces, an der Leiste und Navigation hängen.
    queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
    toast.success(text, { testId });
  };
  // Die eigene Rolle steht in der Liste der Spaces: Fehlt inzwischen das Recht, zeigt die Route das statt der Einstellungen.
  const failed = () => {
    void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    void queryClient.invalidateQueries({ queryKey: detail.queryKey });
  };

  const upload = $api.useMutation("put", "/api/v1/spaces/{spaceId}/icon", {
    onSuccess: (saved) => changed(saved, texts.saved, "toast-picture-saved"),
    onError: failed,
  });
  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/icon", {
    onSuccess: (saved) => changed(saved, texts.removed, "toast-picture-removed"),
    onError: failed,
  });

  return usePictureControl({
    send: (picture) => upload.mutate({ ...path, ...pictureBody(picture) }),
    remove: () => removal.mutate(path),
    removal: { ...texts.confirmRemove.icon, confirm: texts.confirmRemove.confirm },
    pending: upload.isPending || removal.isPending,
    error: upload.error ?? removal.error,
    reset: () => {
      upload.reset();
      removal.reset();
    },
  });
}
