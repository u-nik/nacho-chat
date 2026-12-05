import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { spaceQueries } from "@/lib/queries/spaces";
import { settingsDraft, settingsUpdate } from "@/lib/space-settings";
import { withSpace } from "@/lib/spaces";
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
  // Das Icon für die Vorschau: leer, solange die Eingabe kein Emoji ist, auch bevor ein Fehler am Feld steht.
  previewIcon: string;
  error: unknown;
}

// Die Einstellungen eines Space als ein Formular mit If-Match: Entwurf und ETag stammen aus derselben Antwort.
export function useSpaceSettingsForm(spaceId: string): SpaceSettingsForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const detail = spaceQueries.detail(spaceId);
  const { data: space } = useSuspenseQuery(detail);
  const form = useRecordForm(space, settingsDraft);
  // Fehler an den Feldern erscheinen erst nach dem ersten Versuch zu speichern.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}", {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(detail.queryKey, saved);
      // Name, Icon und Schalter stehen auch in der Liste der Spaces, an der Leiste und Navigation hängen; die Antwort trägt alles davon.
      queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
      // Die Liste sortiert nach dem Namen; ihre Reihenfolge gleicht sich im Hintergrund ab.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      toast.success(messages.settings.saved, { testId: "toast-settings-saved" });
    },
    onError: async (error) => {
      // Die eigene Rolle steht in der Liste der Spaces: Fehlt inzwischen das Recht, zeigt die Route das statt des Formulars.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      // Der neuere Stand wird geholt, die Eingaben bleiben stehen: Das Formular zeigt den Konflikt und lässt wählen.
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
  // Den Konflikt zeigt das Formular selbst, sobald der neuere Stand geladen ist.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Wer weiterarbeitet oder den Konflikt auflöst, hat die Meldung zum letzten Versuch gesehen.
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
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
