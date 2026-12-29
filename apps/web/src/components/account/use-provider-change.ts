import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { providerLoginHref } from "@/lib/auth";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import { useStalePasswordState } from "./use-stale-password-state";

// Linking a provider to the account, or unlinking it (docs/specification.md 5.3).
export type ProviderChange = "link" | "unlink";

export interface ProviderChangeForm {
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  passwordError: "required" | "wrong" | null;
  error: unknown;
}

// The password, or a fresh sign-in, confirms; linking goes on at the provider and comes back to the settings.
export function useProviderChange(
  change: ProviderChange,
  provider: { id: string; name: string },
  hasPassword: boolean,
): ProviderChangeForm {
  const queryClient = useQueryClient();
  const close = useCloseFormDialog();
  const texts = useMessages().profile.security.providers;
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const key = accountQueries.security().queryKey;
  const onError = useStalePasswordState(hasPassword);
  const link = $api.useMutation("post", "/api/v1/account/identity-links", {
    onError,
    onSuccess: () => window.location.assign(providerLoginHref(provider.id, undefined)),
  });
  const unlink = $api.useMutation("delete", "/api/v1/account/identities/{provider}", {
    onError,
    onSuccess: () => {
      queryClient.setQueryData(key, (security) =>
        security === undefined
          ? undefined
          : { ...security, providers: security.providers.filter((linked) => linked.provider !== provider.id) },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      // Those the person allowed while signed in through it end with it (3.30).
      void queryClient.invalidateQueries({ queryKey: accountQueries.connectedApplications().queryKey });
      toast.success(texts.unlink.done({ name: provider.name }), { testId: "toast-provider-unlinked" });
      close();
    },
  });
  const mutation = change === "link" ? link : unlink;
  // Linking leaves the page once it went through.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: password !== "", busy });
  const local = hasPassword && password === "" ? ("required" as const) : null;
  const wrong = hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.body?.password !== undefined;
  return {
    password,
    setPassword: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setPassword(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local !== null) {
        return;
      }
      const body = hasPassword ? { password } : {};
      if (change === "link") {
        link.mutate({ body: { provider: provider.id, ...body } });
      } else {
        unlink.mutate({ params: { path: { provider: provider.id } }, body });
      }
    },
    busy,
    passwordError: wrong ? "wrong" : checked ? local : null,
    error: wrong ? null : mutation.error,
  };
}
