import { LogOut } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { useSignOut } from "./use-sign-out";

export function SignOutButton() {
  const messages = useMessages();
  const { signOut, busy, error } = useSignOut();
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button variant="secondary" onClick={signOut} disabled={busy} data-testid="sign-out">
          <LogOut aria-hidden="true" />
          {busy ? messages.accountMenu.signingOut : messages.accountMenu.signOut}
        </Button>
      </div>
      {error !== null && <ErrorNote error={error} testId="sign-out-error" />}
    </div>
  );
}
