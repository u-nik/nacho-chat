import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { can } from "@/lib/permissions";
import { roleQueries } from "@/lib/queries/roles";
import { spaceQueries } from "@/lib/queries/spaces";
import {
  affectedBySwitches,
  type SwitchDraft,
  type SwitchedRole,
  switchDraft,
  switchesUpdate,
  takenPermissions,
} from "@/lib/roles";
import { withKnownUsage, withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Permission, Space } from "@/types";
import { useConfirmTake } from "./use-confirm-take";

interface BuiltInRoleForm {
  form: RecordForm<Space, SwitchDraft>;
  // Why the person cannot operate a switch; null if they can.
  lockOf: (permission: Permission) => { text: string; code: string } | null;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
}

function savable(form: RecordForm<Space, SwitchDraft>): boolean {
  return form.dirty && !form.outdated;
}

// What members or guests may, as one form with If-Match. It is stored in the settings of the Space (3.3), so draft and
// ETag come from the Space. `fallbackFocus` as for the question before people lose something (useConfirmTake).
export function useBuiltInRoleForm(
  space: Space,
  role: SwitchedRole,
  fallbackFocus: () => HTMLElement | null,
): BuiltInRoleForm {
  const messages = useMessages();
  const texts = messages.roleEditor.page;
  const queryClient = useQueryClient();
  const detail = spaceQueries.detail(space.id);
  const { data: current } = useSuspenseQuery(detail);
  const form = useRecordForm(current, ({ settings }) => switchDraft(role, settings));
  // The input goes on until the dialog about what is taken away is open: what is saved then is what stands there.
  const latest = useRef({ form, settings: current.settings });
  useEffect(() => {
    latest.current = { form, settings: current.settings };
  });
  const confirmTake = useConfirmTake(space.id, fallbackFocus);
  useUnsavedGuard(form.dirty);
  const name = messages.roles[role];

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}", {
    onSuccess: (saved) => {
      form.adopt(saved);
      queryClient.setQueryData(detail.queryKey, (previous) => withKnownUsage(previous, saved));
      // What the person may themselves is in the list of Spaces, and the list of roles says what each one allows.
      queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
      void queryClient.invalidateQueries({ queryKey: roleQueries.list(space.id).queryKey });
      toast.success(texts.saved({ name }), { testId: "toast-role-saved" });
    },
    onError: async (error) => {
      // The person's own role is in the list of Spaces: if the permission is missing by now, the page says so.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // The newer state is fetched and the input stays: the form shows the conflict and lets the person choose.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: detail.queryKey });
      }
    },
  });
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
        form.discard();
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    lockOf: (permission) => {
      // Whoever loses a permission while they change its switch can still put the switch back.
      if (form.changes[permission] !== undefined) {
        return null;
      }
      // Nobody gives or takes what they do not have themselves.
      if (!can(space, permission)) {
        return { text: texts.switchLock, code: "beyond" };
      }
      // The switch for guests widens the one for members and does nothing without it; it keeps its value.
      return role === "guest" && current.settings.membersMayMentionChannel !== true
        ? { text: texts.guestsLock, code: "membersMayMentionChannel" }
        : null;
    },
    submit: async (event) => {
      event.preventDefault();
      if (mutation.isPending || !savable(form)) {
        return;
      }
      const goOn = await confirmTake({
        name,
        permissions: () => (savable(latest.current.form) ? takenPermissions(latest.current.form.changes) : []),
        affected: (roles, taken) => affectedBySwitches(role, taken, latest.current.settings, roles),
      });
      const { form: now } = latest.current;
      if (goOn && savable(now)) {
        mutation.mutate({
          params: { path: { spaceId: space.id }, header: { "If-Match": now.etag } },
          body: switchesUpdate(role, now.changes),
        });
      }
    },
    busy: mutation.isPending,
    error: mutation.isError && !conflictShown ? mutation.error : null,
  };
}
