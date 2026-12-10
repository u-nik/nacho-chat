import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  groupDescriptionProblem,
  groupDraft,
  groupHandleProblem,
  groupNameProblem,
  groupUpdate,
  withGroup,
} from "@/lib/groups";
import { groupQueries, writeGroupList } from "@/lib/queries/groups";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { Group, GroupDraft, Space } from "@/types";
import type { GroupFieldErrors } from "./group-fields";

const FIELDS = ["handle", "name", "description"];

interface EditGroupForm {
  form: RecordForm<Group, GroupDraft>;
  setField: <K extends keyof GroupDraft>(field: K, value: GroupDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: GroupFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// A group's handle, name and description as one form with If-Match: draft and ETag come from the same list. Only what
// the person changed goes to the server.
export function useEditGroupForm(space: Space, group: Group): EditGroupForm {
  const texts = useMessages().groups.edit;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm(group, groupDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = groupQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/groups/{groupId}", {
    onSuccess: (saved) => {
      writeGroupList(queryClient, space.id, (list) => withGroup(list, saved));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      toast.success(texts.saved, { testId: "toast-group-saved" });
      closeDialog();
    },
    // The server's state is fetched and the inputs stay: on a conflict the form lets the person choose.
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty, busy });

  // Only what the person changed is validated: a value that is already saved does not hold up saving.
  const { changes } = form;
  const local = {
    handle: changes.handle === undefined ? null : groupHandleProblem(trimSpace(changes.handle)),
    name: changes.name === undefined ? null : groupNameProblem(trimSpace(changes.name)),
    description: changes.description === undefined ? null : groupDescriptionProblem(changes.description),
  };
  const server = {
    handle: hasErrorCode(mutation.error, "group_handle_taken")
      ? ("taken" as const)
      : fieldErrorCode(mutation.error, "handle"),
    name: fieldErrorCode(mutation.error, "name"),
    description: fieldErrorCode(mutation.error, "description"),
  };
  const atField = server.handle !== null || server.name !== null || server.description !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, FIELDS);
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Whoever keeps working or resolves the conflict has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    form: {
      ...form,
      discard: () => {
        clearError();
        setChecked(false);
        form.discard();
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    setField: (field, value) => {
      clearError();
      form.setField(field, value);
    },
    submit: (event) => {
      event.preventDefault();
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (local.handle !== null || local.name !== null || local.description !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, groupId: group.id }, header: { "If-Match": form.etag } },
        body: groupUpdate(changes),
      });
    },
    busy,
    errors: {
      handle: checked ? (local.handle ?? server.handle) : null,
      name: checked ? (local.name ?? server.name) : null,
      description: checked ? (local.description ?? server.description) : null,
    },
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
