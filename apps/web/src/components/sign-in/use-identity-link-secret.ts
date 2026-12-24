import { useEffect, useState } from "react";
import { linkSecret } from "@/lib/sign-in";
import { clearSession, readSessionText, writeSessionText } from "@/lib/storage";
import { useLinkSecret } from "./use-link-secret";

// The secret of a link of a sign-in through a provider: from the page's address, or, back from a provider at which the
// person signed in to the account first, from this tab, which kept it for the way there and forgets it now.
export function useIdentityLinkSecret(): string | null {
  const opened = useLinkSecret();
  const [kept] = useState(() => linkSecret(readSessionText("identity-link") ?? ""));

  useEffect(() => clearSession("identity-link"), []);

  return opened ?? kept;
}

// Keeps the secret in this tab while the person signs in at a provider: the way back carries no fragment.
export function keepIdentityLinkSecret(secret: string): void {
  writeSessionText("identity-link", secret);
}
