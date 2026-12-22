import { useState } from "react";
import { $api } from "@/lib/api/client";
import { useMessages } from "@/messages";
import type { OneTimeCodeSetup } from "@/types";

export interface OneTimeCodeProposal {
  // The secret the server proposed last; nothing is stored until a code of the app proves it.
  setup: OneTimeCodeSetup | null;
  propose: () => void;
  busy: boolean;
}

// Asks the server for a new secret for an authenticator app; `onProposed` opens the dialog that shows it.
export function useOneTimeCodeProposal(onProposed: () => void): OneTimeCodeProposal {
  const texts = useMessages().profile.security.setup;
  const [setup, setSetup] = useState<OneTimeCodeSetup | null>(null);
  const mutation = $api.useMutation("post", "/api/v1/account/one-time-code-setups", {
    meta: { errorToast: texts.failed },
    onSuccess: (proposed) => {
      setSetup(proposed);
      onProposed();
    },
  });
  return {
    setup,
    propose: () => {
      if (!mutation.isPending) {
        mutation.mutate({});
      }
    },
    busy: mutation.isPending,
  };
}
