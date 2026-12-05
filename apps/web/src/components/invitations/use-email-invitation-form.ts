import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { invitationQueries } from "@/lib/queries/invitations";
import { emailProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface EmailInvitationForm {
  email: string;
  setEmail: (email: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  error: unknown;
}

// Einladung per E-Mail: prüft die Adresse vor dem Senden und leert das Feld nach dem Erfolg.
export function useEmailInvitationForm(space: Space): EmailInvitationForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: async (_invitation, variables) => {
      await queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
      toast.success(messages.invitations.email.sent(variables.body.email ?? ""), { testId: "toast-invitation-sent" });
      setEmail("");
      setChecked(false);
    },
  });

  const trimmed = email.trim();
  const localError = emailProblem(trimmed);
  const serverError = fieldErrorCode(mutation.error, "email");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["email"]);

  return {
    email,
    setEmail: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setEmail(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (mutation.isPending || localError !== null) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: { kind: "email", email: trimmed } });
    },
    busy: mutation.isPending,
    fieldError: checked ? (localError ?? serverError) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
