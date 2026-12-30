import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";
import type { PlatformAccount } from "@/types";

interface AccountLookup {
  email: string;
  setEmail: (email: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  fieldError: FieldErrorCode | null;
  // An error that does not belong to the address; otherwise null.
  error: unknown;
  // What the server said last, about which address.
  found: { email: string; account: PlatformAccount } | null;
}

// Asks whether an address has an account, once per submission: the server records each question, so it is no query that
// would ask again on its own.
export function useAccountLookup(): AccountLookup {
  const [email, setEmail] = useState("");
  const [checked, setChecked] = useState(false);
  const lookup = $api.useMutation("post", "/api/v1/admin/account-lookups");

  const trimmed = trimSpace(email);
  const problem = emailProblem(trimmed);
  const refused = fieldErrorCode(lookup.error, "email");
  const fieldOnly = refused !== null && !hasOtherFieldErrors(lookup.error, ["email"]);

  return {
    email,
    setEmail: (value) => {
      // Whoever keeps typing has seen the message about the last attempt.
      if (lookup.isError) {
        lookup.reset();
      }
      setChecked(false);
      setEmail(value);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (!lookup.isPending && problem === null) {
        lookup.mutate({ body: { email: trimmed } });
      }
    },
    busy: lookup.isPending,
    fieldError: checked ? (problem ?? refused) : null,
    error: lookup.isError && !fieldOnly ? lookup.error : null,
    found:
      lookup.data === undefined || lookup.variables === undefined
        ? null
        : { email: lookup.variables.body.email, account: lookup.data },
  };
}
