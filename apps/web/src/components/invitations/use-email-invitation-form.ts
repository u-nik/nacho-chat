import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { prependListItem } from "@/lib/lists";
import { invitationQueries } from "@/lib/queries/invitations";
import { spaceQueries } from "@/lib/queries/spaces";
import { trimSpace } from "@/lib/text";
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

// Invitation by email: checks the address before sending and empties the field after success.
export function useEmailInvitationForm(space: Space): EmailInvitationForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/invitations", {
    onSuccess: (invitation, variables) => {
      const listKey = invitationQueries.list(space.id).queryKey;
      // The response is the new row of the list; the list reloads in the background.
      queryClient.setQueryData(listKey, (list) => prependListItem(list, invitation));
      void queryClient.invalidateQueries({ queryKey: listKey });
      toast.success(messages.invitations.email.sent(variables.body.email ?? ""), { testId: "toast-invitation-sent" });
      setEmail("");
      setChecked(false);
    },
    // After an error the server's state applies: who may invite and what has already been sent.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
    },
  });

  const trimmed = trimSpace(email);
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
