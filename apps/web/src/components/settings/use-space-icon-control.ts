import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { spaceQueries } from "@/lib/queries/spaces";
import { withKnownUsage, withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// Choose or remove the picture as a Space's icon. The Space's ETag stays as it is: an open settings form does not run
// into a conflict because of it.
export function useSpaceIconControl(spaceId: string): PictureControl {
  const queryClient = useQueryClient();
  const texts = useMessages().picture;
  const detail = spaceQueries.detail(spaceId);
  const path = { params: { path: { spaceId } } };

  const changed = (saved: Space, text: string, testId: string) => {
    queryClient.setQueryData(detail.queryKey, (previous) => withKnownUsage(previous, saved));
    // The icon is also in the list of Spaces, which the rail and navigation depend on.
    queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
    toast.success(text, { testId });
  };
  // The person's own role is in the list of Spaces: if the permission is missing by now, the route shows that instead
  // of the settings.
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
