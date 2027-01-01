import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { canAllowFormulas, canAllowSelfDeleting, canOpenToApplications } from "@/lib/permissions";
import { spaceQueries } from "@/lib/queries/spaces";
import { settingsDraft, settingsUpdate } from "@/lib/space-settings";
import { withKnownUsage, withSpace } from "@/lib/spaces";
import { trimSpace } from "@/lib/text";
import { iconProblem, nameProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import type { Space, SpaceSettingsDraft } from "@/types";

interface SpaceSettingsForm {
  form: RecordForm<Space, SpaceSettingsDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  iconError: FieldErrorCode | null;
  // The icon for the preview: empty as long as the input is not an emoji, even before an error appears at the field.
  previewIcon: string;
  mayOpenToApplications: boolean;
  mayAllowSelfDeleting: boolean;
  mayAllowFormulas: boolean;
  error: unknown;
}

// A Space's settings as one form with If-Match: draft and ETag come from the same response.
export function useSpaceSettingsForm(spaceId: string): SpaceSettingsForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const detail = spaceQueries.detail(spaceId);
  const { data: space } = useSuspenseQuery(detail);
  const form = useRecordForm(space, settingsDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}", {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(detail.queryKey, (previous) => withKnownUsage(previous, saved));
      // Name, icon and switches are also in the list of Spaces, which the rail and navigation depend on; the response
      // carries all of it.
      queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
      // The list sorts by name; its order is reconciled in the background.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      toast.success(messages.settings.saved, { testId: "toast-settings-saved" });
    },
    onError: async (error) => {
      // The person's own role is in the list of Spaces: if the permission is missing by now, the route shows that
      // instead of the form.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // The newer state is fetched and the inputs stay: the form shows the conflict and lets the person choose.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: detail.queryKey });
      }
    },
  });

  const icon = trimSpace(form.draft.icon);
  const local = { name: nameProblem(trimSpace(form.draft.name)), icon: iconProblem(icon) };
  const server = { name: fieldErrorCode(mutation.error, "name"), icon: fieldErrorCode(mutation.error, "icon") };
  const fieldOnly =
    (server.name !== null || server.icon !== null) && !hasOtherFieldErrors(mutation.error, ["name", "icon"]);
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
    submit: (event) => {
      event.preventDefault();
      if (mutation.isPending || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (local.name !== null || local.icon !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId }, header: { "If-Match": form.etag } },
        body: settingsUpdate(form.changes),
      });
    },
    busy: mutation.isPending,
    nameError: checked ? (local.name ?? server.name) : null,
    iconError: checked ? (local.icon ?? server.icon) : null,
    previewIcon: local.icon === null ? icon : "",
    mayOpenToApplications: canOpenToApplications(space.membership.role),
    mayAllowSelfDeleting: canAllowSelfDeleting(space.membership.role),
    mayAllowFormulas: canAllowFormulas(space.membership.role),
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
