import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { withDomain } from "@/lib/domains";
import { domainQueries } from "@/lib/queries/domains";

interface AddDomainForm {
  domain: string;
  setDomain: (domain: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // What is wrong with the domain; `taken`: the Space has it already (`domain_taken`).
  problem: FieldErrorCode | "taken" | null;
  // An error that is not attached to the field; otherwise null.
  error: unknown;
}

// State and flow of "Add domain" (3.34). What a domain looks like the server decides; the new one appears in the list
// with the record that proves it.
export function useAddDomainForm(spaceId: string): AddDomainForm {
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [domain, setDomain] = useState("");
  // A missing domain is named only after the first attempt to add one.
  const [checked, setChecked] = useState(false);
  const listKey = domainQueries.list(spaceId).queryKey;
  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/domains", {
    onSuccess: (added) => {
      queryClient.setQueryData(listKey, (list) => withDomain(list, added));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      closeDialog();
    },
    // Usually another owner has changed the domains in the meantime (the same one, the limit).
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: domain !== "", busy });

  const empty = domain.trim() === "";
  const server = hasErrorCode(mutation.error, "domain_taken") ? "taken" : fieldErrorCode(mutation.error, "domain");
  const fieldOnly = server !== null && !hasOtherFieldErrors(mutation.error, ["domain"]);
  return {
    domain,
    setDomain: (next) => {
      // Whoever changes the domain has seen the message about the last attempt.
      if (mutation.isError) {
        mutation.reset();
      }
      setDomain(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (!busy && !empty) {
        mutation.mutate({ params: { path: { spaceId } }, body: { domain } });
      }
    },
    busy,
    problem: checked && empty ? "required" : server,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
