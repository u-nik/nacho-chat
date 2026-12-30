import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { SpaceDeletionForm } from "@/components/settings/space-deletion-form";
import { $api } from "@/lib/api/client";
import { adoptPlatformSpace } from "@/lib/queries/administration";
import { useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";

// The content of the "Delete space" dialog of a platform admin.
export function DeletePlatformSpaceForm({ space }: { space: PlatformSpace }) {
  const texts = useMessages().settings.danger;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const mutation = $api.useMutation("put", "/api/v1/admin/spaces/{spaceId}/deletion", {
    onSuccess: (detail) => {
      adoptPlatformSpace(queryClient, detail);
      toast.success(texts.deleted({ name: detail.space.name }), { testId: "toast-space-deleted" });
      closeDialog();
    },
  });
  return (
    <SpaceDeletionForm
      slug={space.slug}
      onConfirm={() => mutation.mutate({ params: { path: { spaceId: space.id } }, body: { slug: space.slug } })}
      busy={mutation.isPending || mutation.isSuccess}
      error={mutation.isError ? mutation.error : null}
    />
  );
}
