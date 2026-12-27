import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { ROLES_PATH, roleQueries } from "@/lib/queries/roles";
import { spaceQueries } from "@/lib/queries/spaces";
import { changedFields, hasChanges } from "@/lib/record-form";
import { listedPermissions, permissionSwitches, roleCreate, roleDraft, sourceRole, withRole } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { RoleDraft, Space, SpaceRoleList } from "@/types";
import { roleErrors } from "./role-errors";
import type { RoleFieldErrors } from "./role-fields";

interface CreateRoleForm {
  // The role the new one begins as a copy of (lib/roles.ts, roleKey).
  source: string;
  setSource: (key: string) => void;
  draft: RoleDraft;
  setField: <K extends keyof RoleDraft>(field: K, value: RoleDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  dirty: boolean;
  errors: RoleFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of "New role". It begins with what another role allows, `from` as the address names it; once it exists,
// its own page takes the place of this one.
export function useCreateRoleForm(space: Space, roles: SpaceRoleList, from: string | undefined): CreateRoleForm {
  const texts = useMessages().roleEditor.new;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [source, setSource] = useState(() => sourceRole(roles, from));
  const [initial] = useState(() =>
    roleDraft({ name: "", description: "", permissions: [...listedPermissions(roles, source)] }),
  );
  const [draft, setDraft] = useState(initial);
  // Errors at the fields appear only after the first attempt to create.
  const [checked, setChecked] = useState(false);
  const listKey = roleQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("post", ROLES_PATH, {
    onSuccess: async (role) => {
      queryClient.setQueryData(listKey, (list) => withRole(list, role));
      void queryClient.invalidateQueries({ queryKey: listKey });
      // The input is saved: leaving asks nothing, and "back" leads to the list instead of the empty form.
      await navigate({
        to: "/s/$slug/roles/$roleId",
        params: { slug: space.slug, roleId: role.id },
        replace: true,
        ignoreBlocker: true,
      });
      toast.success(texts.created(role.name), { testId: "toast-role-created" });
    },
    // Usually somebody else has changed the roles in the meantime (a name, the limit), or the own one.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: listKey });
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });

  // Disabled even after success: no second role is created until the page changes.
  const busy = mutation.isPending || mutation.isSuccess;
  const dirty = hasChanges(changedFields(initial, draft));
  useUnsavedGuard(dirty);
  const { local, errors, error } = roleErrors(draft, mutation.error, checked);

  // Whoever keeps working has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    source,
    setSource: (key) => {
      clearError();
      setSource(key);
      setDraft((current) => ({ ...current, ...permissionSwitches(listedPermissions(roles, key)) }));
    },
    draft,
    setField: (field, value) => {
      clearError();
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: roleCreate(draft) });
    },
    busy,
    dirty,
    errors,
    error,
  };
}
