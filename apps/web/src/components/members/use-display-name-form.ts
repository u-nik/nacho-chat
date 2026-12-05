import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { memberQueries } from "@/lib/queries/members";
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

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/members/{memberId}", {
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: memberQueries.list(space.id).queryKey });
      toast.success(messages.members.renamed, { testId: "toast-display-name-saved" });
      closeDialog();
    },
  });

  const trimmed = displayName.trim();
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
      if (busy || localError !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, memberId: member.id } },
        body: { displayName: trimmed },
      });
    },
    busy,
    fieldError: localError ?? serverError,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
