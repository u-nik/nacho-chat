import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { suspensionReasonProblem } from "@/lib/administration";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { adoptPlatformSpace } from "@/lib/queries/administration";
import { useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";

interface SuspensionForm {
  reason: string;
  setReason: (reason: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  // An error that does not belong to the reason; otherwise null.
  error: unknown;
}

// Suspends a Space, or changes the reason of a suspension.
export function useSuspensionForm(space: PlatformSpace): SuspensionForm {
  const texts = useMessages().administration.suspension;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [before] = useState(space.suspension?.reason ?? "");
  const [reason, setReason] = useState(before);
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("put", "/api/v1/admin/spaces/{spaceId}/suspension", {
    onSuccess: (detail) => {
      const changed = space.suspension !== null;
      adoptPlatformSpace(queryClient, detail);
      toast.success(changed ? texts.changed : texts.suspended({ name: detail.space.name }), {
        testId: changed ? "toast-suspension-changed" : "toast-space-suspended",
      });
      closeDialog();
    },
  });

  // Disabled even after success, until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: reason !== before, busy });

  const problem = suspensionReasonProblem(reason);
  const refused = fieldErrorCode(mutation.error, "reason");
  const fieldOnly = refused !== null && !hasOtherFieldErrors(mutation.error, ["reason"]);

  return {
    reason,
    setReason: (value) => {
      // Whoever keeps typing has seen the message about the last attempt.
      if (mutation.isError) {
        mutation.reset();
      }
      setReason(value);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (!busy && problem === null) {
        mutation.mutate({ params: { path: { spaceId: space.id } }, body: { reason } });
      }
    },
    busy,
    fieldError: checked ? (problem ?? refused) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
