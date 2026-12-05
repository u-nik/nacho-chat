import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { replaceListItem } from "@/lib/lists";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { trimSpace } from "@/lib/text";
import { displayNameProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";

interface DisplayNameForm {
  displayName: string;
  setDisplayName: (displayName: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  error: unknown;
}

// Der eigene Anzeigename in einem Space; leer gilt wieder der Name aus dem Profil.
export function useDisplayNameForm(space: Space, member: Member): DisplayNameForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [displayName, setDisplayName] = useState(member.displayName);
  // Der Fehler am Feld erscheint erst nach dem ersten Versuch zu speichern.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    onSuccess: (saved) => {
      const listKey = memberQueries.list(space.id).queryKey;
      // Die Antwort ist der neue Stand der Zeile; die Liste sortiert nach dem Namen und ordnet sich im Hintergrund neu.
      queryClient.setQueryData(listKey, (list) => replaceListItem(list, saved));
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.members.renamed, { testId: "toast-display-name-saved" });
      closeDialog();
    },
    // Nach einem Fehler gilt der Stand des Servers: Meist ist das Mitglied inzwischen deaktiviert oder entfernt.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: memberQueries.list(space.id).queryKey });
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });

  const trimmed = trimSpace(displayName);
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: trimmed !== member.displayName, busy });

  const localError = displayNameProblem(trimmed);
  const serverError = fieldErrorCode(mutation.error, "displayName");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["displayName"]);

  return {
    displayName,
    setDisplayName: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setDisplayName(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || localError !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, memberId: member.id } },
        body: { displayName: trimmed },
      });
    },
    busy,
    fieldError: checked ? (localError ?? serverError) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
