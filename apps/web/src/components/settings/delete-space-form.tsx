import type { Space } from "@/types";
import { SpaceDeletionForm } from "./space-deletion-form";
import { useDeleteSpace } from "./use-delete-space";

// The content of the "Delete space" dialog of an owner.
export function DeleteSpaceForm({ space }: { space: Space }) {
  const { remove, busy, error } = useDeleteSpace(space);
  return <SpaceDeletionForm slug={space.slug} onConfirm={remove} busy={busy} error={error} />;
}
