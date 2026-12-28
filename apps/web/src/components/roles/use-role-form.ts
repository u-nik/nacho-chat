import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { memberKeys } from "@/lib/queries/members";
import { ROLE_PATH, roleQueries } from "@/lib/queries/roles";
import { spaceQueries } from "@/lib/queries/spaces";
import { memberCountOf, roleDraft, roleUpdate, takenPermissions, withRole } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { RoleDraft, Space, SpaceRole } from "@/types";
import { roleErrors } from "./role-errors";
import type { RoleFieldErrors } from "./role-fields";
import { useConfirmTake } from "./use-confirm-take";

interface RoleForm {
  form: RecordForm<SpaceRole, RoleDraft>;
  submit: (event: FormEvent) => void;
  saving: boolean;
  // The role goes meanwhile: nobody saves it.
  deleting: boolean;
  errors: RoleFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// Whether the input can go to the server as it stands.
function savable(form: RecordForm<SpaceRole, RoleDraft>): boolean {
  return form.dirty && !form.outdated && !roleErrors(form.draft, null, false).local;
}

// A role of the Space as one form with If-Match. Before it takes permissions from people it asks; `fallbackFocus` as for
// that dialog.
export function useRoleForm(space: Space, role: SpaceRole, fallbackFocus: () => HTMLElement | null): RoleForm {
  const texts = useMessages().roleEditor;
  const queryClient = useQueryClient();
  const form = useRecordForm(role, roleDraft);
  // The input goes on until the dialog about what is taken away is open: what is saved then is what stands there.
  const latest = useRef({ form, role });
  useEffect(() => {
    latest.current = { form, role };
  });
  const confirmTake = useConfirmTake(space.id, fallbackFocus);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);
  const listKey = roleQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("patch", ROLE_PATH, {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(listKey, (list) => withRole(list, saved));
      void queryClient.invalidateQueries({ queryKey: listKey });
      // The member lists carry its name.
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      toast.success(texts.page.saved({ name: saved.name }), { testId: "toast-role-saved" });
    },
    onError: async (error) => {
      // The person's own role is in the list of Spaces: if they are no owner any more, the page shows the role without
      // the means to change it.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // Once the list is there, a newer state shows as a conflict, and the person decides what becomes of the input. For
      // a role that is gone the page says so, without the form.
      const reloaded = queryClient.invalidateQueries({ queryKey: listKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });

  const deleting = useIsMutating({ mutationKey: ["delete", ROLE_PATH] }) > 0;
  const { errors, error } = roleErrors(form.draft, mutation.error, checked);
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
      setField: (field, value) => {
        clearError();
        form.setField(field, value);
      },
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
    submit: async (event) => {
      event.preventDefault();
      if (mutation.isPending || deleting) {
        return;
      }
      setChecked(true);
      if (!savable(form)) {
        return;
      }
      const goOn = await confirmTake({
        name: role.name,
        permissions: () => (savable(latest.current.form) ? takenPermissions(latest.current.form.changes) : []),
        affected: (roles) => memberCountOf(roles, role.id) ?? 0,
      });
      const { form: now, role: current } = latest.current;
      if (goOn && savable(now)) {
        mutation.mutate({
          params: { path: { spaceId: space.id, roleId: role.id }, header: { "If-Match": now.etag } },
          body: roleUpdate(now.changes, current),
        });
      }
    },
    saving: mutation.isPending,
    deleting,
    errors,
    error: conflictShown ? null : error,
  };
}
