import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type PictureControl, usePictureControl } from "@/components/picture/use-picture-control";
import { $api, pictureBody } from "@/lib/api/client";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { applyMember } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";

// Choose or remove the person's own picture in a Space; the response is the member with the picture that applies now.
export function useMemberAvatarControl(space: Space, member: Member): PictureControl {
  const queryClient = useQueryClient();
  const texts = useMessages().picture;
  const path = { params: { path: { spaceId: space.id, memberId: member.id } } };

  const changed = (saved: Member, text: string, testId: string) => {
    // Wherever the Space shows the person: the list of members, histories, threads, who reacted.
    applyMember(queryClient, space.id, saved);
    toast.success(text, { testId });
  };
  // After an error the server's state applies: usually the member has been deactivated or removed in the meantime.
  const failed = () => {
    void queryClient.invalidateQueries({ queryKey: memberQueries.list(space.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
  };

  const upload = $api.useMutation("put", "/api/v1/spaces/{spaceId}/members/{memberId}/avatar", {
    onSuccess: (saved) => changed(saved, texts.saved, "toast-picture-saved"),
    onError: failed,
  });
  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/members/{memberId}/avatar", {
    onSuccess: (saved) => changed(saved, texts.removed, "toast-picture-removed"),
    onError: failed,
  });

  return usePictureControl({
    send: (picture) => upload.mutate({ ...path, ...pictureBody(picture) }),
    remove: () => removal.mutate(path),
    removal: { ...texts.confirmRemove.member, confirm: texts.confirmRemove.confirm },
    pending: upload.isPending || removal.isPending,
    error: upload.error ?? removal.error,
    reset: () => {
      upload.reset();
      removal.reset();
    },
  });
}
