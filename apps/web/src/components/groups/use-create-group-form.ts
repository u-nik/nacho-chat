import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { EMPTY_GROUP_DRAFT, groupCreate, groupDraftProblems, withGroup } from "@/lib/groups";
import { groupQueries, writeGroupList } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { GroupDraft, Space } from "@/types";
import type { GroupFieldErrors } from "./group-fields";

const FIELDS = ["handle", "name", "description"];

interface CreateGroupForm {
  draft: GroupDraft;
  setField: <K extends keyof GroupDraft>(field: K, value: GroupDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: GroupFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of "Create group". The new group appears in the list at once.
export function useCreateGroupForm(space: Space): CreateGroupForm {
  const texts = useMessages().groups.create;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [draft, setDraft] = useState(EMPTY_GROUP_DRAFT);
  // Errors at the fields appear only after the first attempt to create.
  const [checked, setChecked] = useState(false);
  const listKey = groupQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/groups", {
    onSuccess: (group) => {
      writeGroupList(queryClient, space.id, (list) => withGroup(list, group));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      toast.success(texts.created(group.handle), { testId: "toast-group-created" });
      closeDialog();
    },
    // Usually someone else has changed the groups in the meantime (a handle, the limit).
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const dirty = draft.handle !== "" || draft.name !== "" || draft.description !== "";
  // Disabled even after success: no second group may be created until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty, busy });

  const local = groupDraftProblems(draft);
  const server = {
    handle: hasErrorCode(mutation.error, "group_handle_taken")
      ? ("taken" as const)
      : fieldErrorCode(mutation.error, "handle"),
    name: fieldErrorCode(mutation.error, "name"),
    description: fieldErrorCode(mutation.error, "description"),
  };
  const atField = server.handle !== null || server.name !== null || server.description !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, FIELDS);

  return {
    draft,
    setField: (field, value) => {
      // Whoever keeps typing has seen the message about the last attempt.
      if (mutation.isError) {
        mutation.reset();
      }
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local.handle !== null || local.name !== null || local.description !== null) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: groupCreate(draft) });
    },
    busy,
    errors: {
      handle: checked ? (local.handle ?? server.handle) : null,
      name: checked ? (local.name ?? server.name) : null,
      description: checked ? (local.description ?? server.description) : null,
    },
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
